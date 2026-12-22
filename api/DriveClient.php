<?php
/**
 * api/DriveClient.php — Google-Drive-Zugriff für die church-App (privates Konto via OAuth).
 *
 * Auth: OAuth 2.0 mit Offline-Refresh-Token. Das Refresh-Token + ein gecachtes
 * Access-Token liegen in .secrets/gdrive-token.json (außerhalb Web-Root).
 *
 * Konfiguration (.secrets/.env):
 *   GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GDRIVE_REDIRECT_URI
 *
 * Nutzung:
 *   $d = new DriveClient();
 *   if (!$d->isConnected()) header('Location: '.$d->getAuthUrl($state));
 *   $d->handleCallback($code);            // im OAuth-Callback
 *   $token = $d->getAccessToken();        // gültiges Access-Token (auto-refresh)
 *   $d->listFolder($folderId);            // Dateien eines Ordners
 *   $d->streamFile($fileId);              // Datei an den Browser streamen
 */

require_once __DIR__ . '/env-loader.php';

class DriveClient {
    const AUTH_URI  = 'https://accounts.google.com/o/oauth2/v2/auth';
    const TOKEN_URI = 'https://oauth2.googleapis.com/token';
    const API       = 'https://www.googleapis.com/drive/v3';
    const SCOPE     = 'https://www.googleapis.com/auth/drive';

    /** Token-Datei im Secrets-Verzeichnis (portabel, nicht hart verdrahtet). */
    private static function tokenFile(): string {
        require_once __DIR__ . '/env-loader.php';
        return church_secret_path('gdrive-token.json');
    }

    private string $clientId;
    private string $clientSecret;
    private string $redirectUri;

    public function __construct() {
        $this->clientId     = $_ENV['GDRIVE_CLIENT_ID'] ?? '';
        $this->clientSecret = $_ENV['GDRIVE_CLIENT_SECRET'] ?? '';
        $this->redirectUri  = $_ENV['GDRIVE_REDIRECT_URI'] ?? '';
    }

    public function isConfigured(): bool {
        return $this->clientId !== '' && $this->clientSecret !== '' && $this->redirectUri !== '';
    }

    public function isConnected(): bool {
        $t = $this->readToken();
        return !empty($t['refresh_token']);
    }

    /** Consent-URL (offline + erzwungener Consent, damit ein Refresh-Token kommt). */
    public function getAuthUrl(string $state): string {
        return self::AUTH_URI . '?' . http_build_query([
            'client_id'              => $this->clientId,
            'redirect_uri'           => $this->redirectUri,
            'response_type'          => 'code',
            'scope'                  => self::SCOPE,
            'access_type'            => 'offline',
            'prompt'                 => 'consent',
            'include_granted_scopes' => 'true',
            'state'                  => $state,
        ]);
    }

    /** Tauscht den Auth-Code gegen Tokens und speichert das Refresh-Token. */
    public function handleCallback(string $code): void {
        $resp = $this->postToken([
            'code'          => $code,
            'client_id'     => $this->clientId,
            'client_secret' => $this->clientSecret,
            'redirect_uri'  => $this->redirectUri,
            'grant_type'    => 'authorization_code',
        ]);
        if (empty($resp['refresh_token'])) {
            throw new Exception('No refresh token received — please remove access in Google and reconnect (prompt=consent).');
        }
        $this->writeToken([
            'refresh_token' => $resp['refresh_token'],
            'access_token'  => $resp['access_token'] ?? '',
            'expires_at'    => time() + (int)($resp['expires_in'] ?? 3600) - 60,
        ]);
    }

    /** Gültiges Access-Token (refresht automatisch). */
    public function getAccessToken(): string {
        $t = $this->readToken();
        if (empty($t['refresh_token'])) throw new Exception('Google Drive is not connected.');
        if (!empty($t['access_token']) && ($t['expires_at'] ?? 0) > time()) {
            return $t['access_token'];
        }
        $resp = $this->postToken([
            'client_id'     => $this->clientId,
            'client_secret' => $this->clientSecret,
            'refresh_token' => $t['refresh_token'],
            'grant_type'    => 'refresh_token',
        ]);
        if (empty($resp['access_token'])) {
            throw new Exception('Access token refresh failed: ' . json_encode($resp));
        }
        $t['access_token'] = $resp['access_token'];
        $t['expires_at']   = time() + (int)($resp['expires_in'] ?? 3600) - 60;
        $this->writeToken($t);
        return $t['access_token'];
    }

    public function disconnect(): void {
        if (is_file(self::tokenFile())) @unlink(self::tokenFile());
    }

    /** Konto-Info + Speicherkontingent (about.get). */
    public function about(): array {
        return $this->apiGet('/about', ['fields' => 'user(emailAddress,displayName),storageQuota']);
    }

    /** Dateien eines Ordners (nicht rekursiv). */
    public function listFolder(string $folderId, ?string $pageToken = null): array {
        return $this->apiGet('/files', [
            'q'        => "'" . $folderId . "' in parents and trashed=false",
            'fields'   => 'nextPageToken,files(id,name,mimeType,size,modifiedTime)',
            'pageSize' => 200,
            'orderBy'  => 'name',
            'supportsAllDrives'      => 'true',
            'includeItemsFromAllDrives' => 'true',
            'pageToken' => $pageToken,
        ]);
    }

    /** Ordner anlegen (optional unter parentId). */
    public function createFolder(string $name, ?string $parentId = null): array {
        $body = ['name' => $name, 'mimeType' => 'application/vnd.google-apps.folder'];
        if ($parentId) $body['parents'] = [$parentId];
        return $this->apiPostJson('/files?fields=id,name,webViewLink&supportsAllDrives=true', $body);
    }

    /** Sucht einen Ordner nach Name (optional unter parentId), sonst null. */
    public function findFolder(string $name, ?string $parentId = null): ?array {
        $q = "mimeType='application/vnd.google-apps.folder' and trashed=false and name='" . str_replace("'", "\\'", $name) . "'";
        if ($parentId) $q .= " and '" . $parentId . "' in parents";
        $r = $this->apiGet('/files', ['q' => $q, 'fields' => 'files(id,name,webViewLink)', 'supportsAllDrives' => 'true']);
        return $r['files'][0] ?? null;
    }

    public function findOrCreateFolder(string $name, ?string $parentId = null): array {
        return $this->findFolder($name, $parentId) ?? $this->createFolder($name, $parentId);
    }

    public function getMeta(string $fileId): array {
        return $this->apiGet('/files/' . rawurlencode($fileId), [
            'fields' => 'id,name,mimeType,size,modifiedTime,parents',
            'supportsAllDrives' => 'true',
        ]);
    }

    /**
     * Verschiebt und/oder benennt eine Datei um (Drive-File-ID bleibt gleich → Links gültig).
     * @param ?string $name         neuer Dateiname (null/leer = unverändert)
     * @param ?string $addParent    Ziel-Ordner-ID (null = kein Verschieben)
     * @param ?string $removeParent bisheriger Ordner-ID (entfernen)
     */
    public function updateFile(string $fileId, ?string $name = null, ?string $addParent = null, ?string $removeParent = null): array {
        $query = ['supportsAllDrives' => 'true', 'fields' => 'id,name,parents'];
        if ($addParent)    $query['addParents'] = $addParent;
        if ($removeParent) $query['removeParents'] = $removeParent;
        $body = [];
        if ($name !== null && $name !== '') $body['name'] = $name;
        return $this->apiPatch('/files/' . rawurlencode($fileId), $query, $body);
    }

    /**
     * Kopiert eine Datei INNERHALB von Google Drive (kein Download/Upload) in $parentId.
     * Genutzt fuer das Klonen des Archivs in eine weitere Instanz (scripts/clone-drive-archive.php).
     * @return array ['id' => neue Datei-ID, 'name' => …]
     */
    public function copyFile(string $fileId, string $parentId, ?string $name = null): array {
        $body = ['parents' => [$parentId]];
        if ($name !== null && $name !== '') $body['name'] = $name;
        return $this->apiPostJson('/files/' . rawurlencode($fileId) . '/copy?fields=id,name&supportsAllDrives=true', $body);
    }

    /** Verschiebt eine Datei in den Drive-Papierkorb (wiederherstellbar). */
    public function trashFile(string $fileId): array {
        return $this->apiPatch('/files/' . rawurlencode($fileId),
            ['supportsAllDrives' => 'true', 'fields' => 'id,trashed'], ['trashed' => true]);
    }

    /**
     * Ersetzt den Datei-INHALT (Drive-File-ID bleibt gleich → alle Links/Referenzen
     * bleiben gültig). Genutzt um eine gedrehte PDF beim Import zurückzuschreiben.
     * @return bool true bei HTTP 2xx
     */
    public function updateFileContent(string $fileId, string $localPath, string $mime = 'application/pdf'): bool {
        $data = @file_get_contents($localPath);
        if ($data === false) return false;
        $url = 'https://www.googleapis.com/upload/drive/v3/files/' . rawurlencode($fileId)
            . '?uploadType=media&supportsAllDrives=true';
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST  => 'PATCH',
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => [
                'Authorization: Bearer ' . $this->getAccessToken(),
                'Content-Type: ' . $mime,
            ],
            CURLOPT_POSTFIELDS     => $data,
            CURLOPT_TIMEOUT        => 120,
        ]);
        curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        return $http >= 200 && $http < 300;
    }

    /**
     * Lädt eine NEUE Datei zu Drive hoch (multipart: Metadaten + Inhalt in einem Request).
     * Anders als updateFileContent() (ersetzt vorhandene Datei) erzeugt dies eine neue
     * Drive-Datei und liefert deren frische ID zurück. Genutzt vom Archiv-Bulk-Import,
     * um lokal hochgeladene PDFs direkt nach Drive auszulagern (Server-Entlastung).
     *
     * @param string  $localPath lokaler Pfad der hochzuladenden Datei
     * @param string  $name      Dateiname auf Drive
     * @param ?string $parentId  Ziel-Ordner-ID (null = Drive-Root)
     * @param string  $mime      MIME-Typ
     * @return array  ['id' => ..., 'name' => ...]
     */
    public function createFile(string $localPath, string $name, ?string $parentId = null, string $mime = 'application/pdf'): array {
        if (!is_file($localPath)) throw new Exception('createFile: file not readable: ' . $localPath);
        $size = filesize($localPath);

        $meta = ['name' => $name];
        if ($parentId) $meta['parents'] = [$parentId];

        // Resumable-Upload statt multipart-in-memory: große PDFs (z.B. Chant-Sammelbände) würden
        // sonst mehrfach im RAM liegen (file_get_contents + Body-Konkatenation + curl-Kopie) und das
        // 128-MB-Limit sprengen. Hier wird der Inhalt direkt von der Platte gestreamt.
        $token = $this->getAccessToken();

        // 1) Session initiieren (nur Metadaten) → Upload-URL aus dem Location-Header.
        $initUrl = 'https://www.googleapis.com/upload/drive/v3/files'
            . '?uploadType=resumable&supportsAllDrives=true&fields=id,name';
        $ch = curl_init($initUrl);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => json_encode($meta),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER         => true,
            CURLOPT_HTTPHEADER     => [
                'Authorization: Bearer ' . $token,
                'Content-Type: application/json; charset=UTF-8',
                'X-Upload-Content-Type: ' . $mime,
                'X-Upload-Content-Length: ' . $size,
            ],
            CURLOPT_TIMEOUT        => 60,
        ]);
        $initResp = curl_exec($ch);
        $initHttp = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $hdrSize  = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        curl_close($ch);
        if ($initHttp < 200 || $initHttp >= 300) {
            throw new Exception('Drive createFile init ' . $initHttp . ': ' . substr((string)$initResp, 0, 200));
        }
        if (!preg_match('/^location:\s*(\S+)/im', substr((string)$initResp, 0, $hdrSize), $m)) {
            throw new Exception('Drive createFile: no resumable upload URL received');
        }
        $sessionUrl = trim($m[1]);

        // 2) Inhalt per PUT aus dem Dateihandle streamen (konstanter Speicherverbrauch).
        $fp = fopen($localPath, 'rb');
        if (!$fp) throw new Exception('createFile: file cannot be opened: ' . $localPath);
        $ch = curl_init($sessionUrl);
        curl_setopt_array($ch, [
            CURLOPT_UPLOAD         => true,   // PUT, streamt aus CURLOPT_INFILE
            CURLOPT_INFILE         => $fp,
            CURLOPT_INFILESIZE     => $size,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => [
                'Authorization: Bearer ' . $token,
                'Content-Type: ' . $mime,
            ],
            CURLOPT_TIMEOUT        => 300,
        ]);
        $resp = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        fclose($fp);
        $out = json_decode((string)$resp, true) ?: [];
        if ($http < 200 || $http >= 300 || empty($out['id'])) {
            throw new Exception('Drive createFile ' . $http . ': ' . ($out['error']['message'] ?? substr((string)$resp, 0, 200)));
        }
        return $out;
    }

    /** Streamt den Datei-Inhalt direkt an den Client (für download.php). */
    public function streamFile(string $fileId): void {
        $url = self::API . '/files/' . rawurlencode($fileId) . '?alt=media&supportsAllDrives=true';
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $this->getAccessToken()],
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_WRITEFUNCTION  => function ($c, $data) { echo $data; return strlen($data); },
        ]);
        curl_exec($ch);
        curl_close($ch);
    }

    /**
     * Lädt eine Datei in eine lokale Datei (z.B. für Thumbnail-Erzeugung).
     * $timeout: Gesamt-Timeout in Sekunden (Default 120 wie bisher; große Staging-Uploads brauchen mehr).
     */
    public function downloadToFile(string $fileId, string $destPath, int $timeout = 120): bool {
        $fp = fopen($destPath, 'wb');
        if (!$fp) return false;
        $url = self::API . '/files/' . rawurlencode($fileId) . '?alt=media&supportsAllDrives=true';
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $this->getAccessToken()],
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_FILE           => $fp,
            CURLOPT_TIMEOUT        => $timeout,
        ]);
        $ok = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        fclose($fp);
        if (!$ok || $http < 200 || $http >= 300) { @unlink($destPath); return false; }
        return true;
    }

    // ─────────────── Direkt-Upload aus dem Browser (Staging) ───────────────

    /**
     * Erzeugt eine Resumable-Upload-Session, in die der BROWSER die Datei direkt (in Chunks)
     * hochlädt — der Inhalt läuft nicht über unseren Server (kein 8-MB-Limit).
     * Wichtig: $origin = Browser-Origin (z.B. https://church-management.com). Google bindet die
     * Session daran und liefert für PUTs von dort die CORS-Header (inkl. Expose „Range").
     * Chunks müssen Vielfache von 256 KiB sein (außer dem letzten).
     *
     * @param array $appProperties private Metadaten an der Datei (z.B. uploadedBy, sha1)
     * @return string Session-URL (Capability — nur an den berechtigten Client geben)
     */
    public function createResumableSession(string $name, string $parentId, string $mime, int $size, ?string $origin = null, array $appProperties = []): string {
        $meta = ['name' => $name, 'parents' => [$parentId], 'mimeType' => $mime];
        if ($appProperties) $meta['appProperties'] = array_map('strval', $appProperties);
        $headers = [
            'Authorization: Bearer ' . $this->getAccessToken(),
            'Content-Type: application/json; charset=UTF-8',
            'X-Upload-Content-Type: ' . $mime,
            'X-Upload-Content-Length: ' . $size,
        ];
        if ($origin) $headers[] = 'Origin: ' . $origin;
        $ch = curl_init('https://www.googleapis.com/upload/drive/v3/files'
            . '?uploadType=resumable&supportsAllDrives=true&fields=id,name,size,md5Checksum,mimeType');
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => json_encode($meta),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER         => true,
            CURLOPT_HTTPHEADER     => $headers,
            CURLOPT_TIMEOUT        => 30,
        ]);
        $resp = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $hdrSize = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        curl_close($ch);
        if ($http < 200 || $http >= 300) {
            $body = json_decode(substr((string)$resp, (int)$hdrSize), true) ?: [];
            throw new Exception('Drive resumable init ' . $http . ': ' . ($body['error']['message'] ?? substr((string)$resp, (int)$hdrSize, 200)));
        }
        if (!preg_match('/^location:\s*(\S+)/im', substr((string)$resp, 0, (int)$hdrSize), $m)) {
            throw new Exception('Drive resumable init: no session URL received');
        }
        return trim($m[1]);
    }

    /** Verschiebt eine Datei in einen anderen Ordner und benennt sie optional um (ID bleibt). */
    public function moveFile(string $fileId, string $newParentId, ?string $oldParentId = null, ?string $newName = null): array {
        return $this->updateFile($fileId, $newName, $newParentId, $oldParentId);
    }

    /** Ausführliche Metadaten (Größe, MD5, Eltern, Papierkorb, Zeiten, appProperties). */
    public function getFileInfo(string $fileId): array {
        return $this->apiGet('/files/' . rawurlencode($fileId), [
            'fields' => 'id,name,mimeType,size,md5Checksum,parents,trashed,createdTime,modifiedTime,appProperties',
            'supportsAllDrives' => 'true',
        ]);
    }

    /** Setzt/überschreibt appProperties (Wert null löscht den Schlüssel). */
    public function setAppProperties(string $fileId, array $props): array {
        return $this->apiPatch('/files/' . rawurlencode($fileId),
            ['supportsAllDrives' => 'true', 'fields' => 'id,appProperties'], ['appProperties' => $props]);
    }

    /** Dateien eines Ordners mit ausführlichen Metadaten (für Staging-Prüfung/Aufräumen). */
    public function listFolderDetailed(string $folderId, ?string $pageToken = null, ?string $nameEquals = null): array {
        $q = "'" . $folderId . "' in parents and trashed=false";
        if ($nameEquals !== null) $q .= " and name='" . str_replace(['\\', "'"], ['\\\\', "\\'"], $nameEquals) . "'";
        return $this->apiGet('/files', [
            'q'        => $q,
            'fields'   => 'nextPageToken,files(id,name,mimeType,size,md5Checksum,parents,createdTime,modifiedTime,appProperties)',
            'pageSize' => 200,
            'supportsAllDrives'         => 'true',
            'includeItemsFromAllDrives' => 'true',
            'pageToken' => $pageToken,
        ]);
    }

    // ─────────────── intern ───────────────

    private function apiGet(string $path, array $query = []): array {
        $query = array_filter($query, fn($v) => $v !== null);
        $url = self::API . $path . '?' . http_build_query($query);
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => ['Authorization: Bearer ' . $this->getAccessToken()],
            CURLOPT_TIMEOUT        => 30,
        ]);
        $resp = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        $data = json_decode((string)$resp, true) ?: [];
        if ($http < 200 || $http >= 300) {
            throw new Exception('Drive API ' . $http . ': ' . ($data['error']['message'] ?? substr((string)$resp, 0, 200)));
        }
        return $data;
    }

    private function apiPostJson(string $path, array $body): array {
        $ch = curl_init(self::API . $path);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => json_encode($body),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => [
                'Authorization: Bearer ' . $this->getAccessToken(),
                'Content-Type: application/json',
            ],
            CURLOPT_TIMEOUT        => 30,
        ]);
        $resp = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        $data = json_decode((string)$resp, true) ?: [];
        if ($http < 200 || $http >= 300) {
            throw new Exception('Drive API ' . $http . ': ' . ($data['error']['message'] ?? substr((string)$resp, 0, 200)));
        }
        return $data;
    }

    private function apiPatch(string $path, array $query, array $body): array {
        $query = array_filter($query, fn($v) => $v !== null);
        $url = self::API . $path . '?' . http_build_query($query);
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_CUSTOMREQUEST  => 'PATCH',
            CURLOPT_POSTFIELDS     => json_encode($body),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER     => [
                'Authorization: Bearer ' . $this->getAccessToken(),
                'Content-Type: application/json',
            ],
            CURLOPT_TIMEOUT        => 30,
        ]);
        $resp = curl_exec($ch);
        $http = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        $data = json_decode((string)$resp, true) ?: [];
        if ($http < 200 || $http >= 300) {
            throw new Exception('Drive API ' . $http . ': ' . ($data['error']['message'] ?? substr((string)$resp, 0, 200)));
        }
        return $data;
    }

    private function postToken(array $fields): array {
        $ch = curl_init(self::TOKEN_URI);
        curl_setopt_array($ch, [
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => http_build_query($fields),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT        => 30,
        ]);
        $resp = curl_exec($ch);
        $err  = curl_error($ch);
        curl_close($ch);
        if ($err) throw new Exception('Token-Request cURL: ' . $err);
        return json_decode((string)$resp, true) ?: [];
    }

    private function readToken(): array {
        if (!is_file(self::tokenFile())) return [];
        return json_decode((string)file_get_contents(self::tokenFile()), true) ?: [];
    }

    private function writeToken(array $t): void {
        file_put_contents(self::tokenFile(), json_encode($t), LOCK_EX);
        @chmod(self::tokenFile(), 0600);
    }
}
