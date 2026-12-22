/**
 * /src/core/config.js
 * Zentrale Konfiguration der Church App (Kirchenname je Instanz: AppConfig church_name)
 */

export const CONFIG = {
  app: {
    name: 'Church App',
    version: '2.3',
    debug: true
  },

  // Session Management
  session: {
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 Tage
    gracePeriod: 5 * 60 * 1000, // 5 Minuten
    storageKeys: {
      userData: 'church_userData',
      isLoggedIn: 'church_isLoggedIn',
      lastActivity: 'church_lastActivity',
      lastTab: 'church_lastTab'
    }
  },

  // API Endpoints
  api: {
    proxy: '/api/db-proxy.php',
    login: '/api/login.php'
  }
};

export default CONFIG;