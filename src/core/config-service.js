/**
 * /src/core/config-service.js
 * Central Configuration Service
 *
 * Loads config values from Ninox AppConfig table.
 * All config values must exist in AppConfig - no hardcoded fallbacks.
 */

import { dataService } from './data-service.js';
import { logger } from './logger.js';
import { apiFetch } from './api-client.js';

// In-memory cache
let configCache = new Map();
let isLoaded = false;
let loadPromise = null;

/**
 * Load all config values from database
 * @param {boolean} forceReload - Force reload from DB
 * @returns {Promise<void>}
 */
async function loadConfig(forceReload = false) {
    if (isLoaded && !forceReload) return;

    // Prevent multiple simultaneous loads
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
        try {
            const data = await dataService.load('AppConfig', forceReload);

            configCache.clear();

            if (data && Array.isArray(data)) {
                for (const item of data) {
                    const record = item.fields || item;
                    const key = record.Key;
                    const id = record.AppConfigID || record.id || item.id;

                    if (key) {
                        configCache.set(key, {
                            value: record.Value || '',
                            type: record.Type || 'text',
                            category: record.Category || 'general',
                            label: record.Label || key,
                            description: record.Description || '',
                            id: id
                        });
                    } else {
                        logger.warn('[ConfigService] Record missing Key:', record);
                    }
                }
            } else {
                logger.warn('[ConfigService] No data or invalid format:', data);
            }

            isLoaded = true;
        } catch (error) {
            logger.error('[ConfigService] Failed to load config:', error);
            // Continue with defaults
            isLoaded = true;
        } finally {
            loadPromise = null;
        }
    })();

    return loadPromise;
}

/**
 * Get a config value (string)
 * @param {string} key - Config key
 * @param {string} [defaultValue] - Optional default if not in AppConfig
 * @returns {string}
 */
export function get(key, defaultValue = '') {
    const entry = configCache.get(key);
    if (entry && entry.value !== '') {
        return entry.value;
    }
    return defaultValue;
}

/**
 * Get a config value as number
 * @param {string} key - Config key
 * @param {number} [defaultValue] - Optional default if not in AppConfig
 * @returns {number}
 */
export function getNumber(key, defaultValue = 0) {
    const value = get(key);
    const num = parseFloat(value);
    if (!isNaN(num)) return num;
    return defaultValue;
}

/**
 * Get a config value as boolean
 * @param {string} key - Config key
 * @param {boolean} [defaultValue] - Override default
 * @returns {boolean}
 */
export function getBoolean(key, defaultValue) {
    const value = get(key);
    if (value === 'true' || value === '1') return true;
    if (value === 'false' || value === '0') return false;
    return defaultValue ?? false;
}

/**
 * Get a config value as time (HH:MM)
 * @param {string} key - Config key
 * @param {string} [defaultValue] - Optional default if not in AppConfig
 * @returns {string} - Time in HH:MM format
 */
export function getTime(key, defaultValue = '00:00') {
    const value = get(key, defaultValue);
    // Validate HH:MM format
    if (/^\d{1,2}:\d{2}$/.test(value)) {
        return value;
    }
    return defaultValue;
}

/**
 * Get all config values for a category
 * @param {string} category - Category name
 * @returns {Object[]} - Array of config objects
 */
function getByCategory(category) {
    const result = [];
    for (const [key, entry] of configCache) {
        if (entry.category === category) {
            result.push({ key, ...entry });
        }
    }
    return result;
}

/**
 * Get all config values
 * @returns {Object[]} - Array of all config objects
 */
export function getAll() {
    const result = [];
    for (const [key, entry] of configCache) {
        result.push({ key, ...entry });
    }
    return result;
}

/**
 * Get all available categories
 * @returns {string[]}
 */
function getCategories() {
    const categories = new Set();
    for (const entry of configCache.values()) {
        categories.add(entry.category);
    }
    return Array.from(categories).sort();
}

/**
 * Update a config value in the database
 * @param {string} key - Config key
 * @param {string} value - New value
 * @returns {Promise<boolean>}
 */
export async function set(key, value) {
    // Ensure config is loaded
    if (!isLoaded) {
        await loadConfig();
    }

    let entry = configCache.get(key);

    // Key not in cache? Force-reload from DB (may have been added externally)
    if (!entry) {
        logger.info(`[ConfigService] Key "${key}" not in cache, force-reloading...`);
        await loadConfig(true);
        entry = configCache.get(key);
    }

    // Still not found? Create it
    if (!entry) {
        logger.info(`[ConfigService] Key "${key}" not in DB, creating...`);
        const created = await create({ key, value, type: 'text', category: 'general', label: key });
        return created;
    }

    if (!entry.id) {
        logger.error(`[ConfigService] Config key "${key}" found but has no ID:`, entry);
        return false;
    }

    try {
        await apiFetch(`/api/db-proxy.php?table=AppConfig&id=${entry.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { Value: String(value) } })
        });

        // Update cache
        entry.value = String(value);
        configCache.set(key, entry);

        // Update localStorage cache
        updateLocalStorageCache();

        return true;
    } catch (error) {
        logger.error(`[ConfigService] Failed to update "${key}":`, error);
        return false;
    }
}

/**
 * Create a new config entry
 * @param {Object} config - Config object
 * @returns {Promise<boolean>}
 */
export async function create(config) {
    const { key, value, type, category, label, description } = config;

    if (!key) {
        logger.error('[ConfigService] Key is required');
        return false;
    }

    if (configCache.has(key)) {
        logger.error(`[ConfigService] Key "${key}" already exists`);
        return false;
    }

    try {
        const result = await apiFetch('/api/db-proxy.php?table=AppConfig', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                fields: {
                    Key: key,
                    Value: value || '',
                    Type: type || 'text',
                    Category: category || 'general',
                    Label: label || key,
                    Description: description || ''
                }
            })
        });

        const id = result.data?.id || result.id;

        // Update cache
        configCache.set(key, {
            value: value || '',
            type: type || 'text',
            category: category || 'general',
            label: label || key,
            description: description || '',
            id
        });

        updateLocalStorageCache();

        return true;
    } catch (error) {
        logger.error(`[ConfigService] Failed to create "${key}":`, error);
        return false;
    }
}

/**
 * Delete a config entry
 * @param {string} key - Config key
 * @returns {Promise<boolean>}
 */
export async function remove(key) {
    const entry = configCache.get(key);
    if (!entry || !entry.id) {
        logger.error(`[ConfigService] Config key "${key}" not found`);
        return false;
    }

    try {
        await apiFetch(`/api/db-proxy.php?table=AppConfig&id=${entry.id}`, {
            method: 'DELETE'
        });

        // Update cache
        configCache.delete(key);
        updateLocalStorageCache();

        return true;
    } catch (error) {
        logger.error(`[ConfigService] Failed to delete "${key}":`, error);
        return false;
    }
}

/**
 * Check if config is loaded
 * @returns {boolean}
 */
function isConfigLoaded() {
    return isLoaded;
}

/**
 * Wait for config to be loaded
 * @returns {Promise<void>}
 */
async function waitForConfig() {
    if (isLoaded) return;
    await loadConfig();
}

// Update localStorage cache
function updateLocalStorageCache() {
    const data = [];
    for (const [key, entry] of configCache) {
        data.push({
            Key: key,
            Value: entry.value,
            Type: entry.type,
            Category: entry.category,
            Label: entry.label,
            Description: entry.description,
            AppConfigID: entry.id
        });
    }
    dataService.setLocalData('AppConfig', data);
}

// Export as configService object for convenience
export const configService = {
    load: loadConfig,
    get,
    getNumber,
    getBoolean,
    getTime,
    getByCategory,
    getAll,
    getCategories,
    set,
    create,
    remove,
    isLoaded: isConfigLoaded,
    waitFor: waitForConfig
};

export default configService;
