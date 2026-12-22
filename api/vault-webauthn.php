<?php
/**
 * api/vault-webauthn.php (aus der Show-Verwaltung übernommen, 15.12.2026) — Passkeys prüfen (WebAuthn Level 2, nur das, was die zweite Anmeldestufe braucht).
 *
 * Zwei Prüfungen, beide ohne Zustand (Challenge und gespeicherte Schlüssel reicht der Aufrufer herein,
 * api/zweite-stufe-passkey.php):
 *
 *   registrierung()  Antwort von navigator.credentials.create(): liefert Credential-ID, öffentlichen
 *                    Schlüssel (PEM), Algorithmus und Zähler zum Speichern.
 *   anmeldung()      Antwort von navigator.credentials.get(): prüft die Signatur gegen den gespeicherten
 *                    Schlüssel und liefert den neuen Zählerstand.
 *
 * Geprüft wird jeweils: Art der Antwort (webauthn.create / webauthn.get), Challenge (zeitsicherer Vergleich),
 * Origin (genau https://<Host der Installation>), rpIdHash (SHA-256 des Hosts), „Benutzer anwesend“ UND
 * „Benutzer geprüft“ (Touch ID, Face ID, Geräte-Code), Algorithmus ES256 oder RS256, bei der Anmeldung die
 * Signatur und der Signaturzähler (muss steigen, sobald der Authenticator überhaupt zählt — Passkeys aus dem
 * iCloud-Schlüsselbund melden immer 0).
 *
 * Attestation („welches Gerät ist das?“) wird nicht verlangt und nicht ausgewertet (attestation: none) —
 * für eine zweite Stufe zählt nur, dass derselbe Schlüssel wiederkommt.
 *
 * Jede Ablehnung ist eine WebAuthnFehler-Exception mit einem kurzen Grund fürs Server-Log.
 */
final class WebAuthnFehler extends \RuntimeException {}

final class WebAuthn
{
    public const ES256 = -7;
    public const RS256 = -257;

    public static function b64url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    public static function b64urlDecode(string $text): string
    {
        $roh = base64_decode(strtr($text, '-_', '+/'), true);
        if ($roh === false) throw new WebAuthnFehler('kein gültiges base64url');
        return $roh;
    }

    /**
     * @param string $clientDataJson     roh (Bytes), wie vom Browser geliefert
     * @param string $attestationObject  roh (CBOR)
     * @param string $challenge          die ausgegebene Challenge (base64url)
     * @return array{credentialId:string, publicKey:string, algorithmus:int, zaehler:int}  credentialId als base64url
     */
    public static function registrierung(string $clientDataJson, string $attestationObject, string $challenge, string $origin, string $rpId): array
    {
        self::clientDaten($clientDataJson, 'webauthn.create', $challenge, $origin);

        $pos = 0;
        $att = self::cbor($attestationObject, $pos);
        if (!is_array($att) || !isset($att['authData']) || !is_string($att['authData'])) throw new WebAuthnFehler('attestationObject ohne authData');
        $auth = self::authDaten($att['authData'], $rpId);
        if (!($auth['flags'] & 0x40)) throw new WebAuthnFehler('keine Schlüsseldaten in der Antwort');

        // attestedCredentialData: AAGUID (16) | Länge (2) | Credential-ID | COSE-Schlüssel (CBOR)
        $d = $att['authData'];
        if (strlen($d) < 55) throw new WebAuthnFehler('authData zu kurz');
        $laenge = unpack('n', substr($d, 53, 2))[1];
        if ($laenge < 1 || $laenge > 1023 || strlen($d) < 55 + $laenge + 1) throw new WebAuthnFehler('Credential-ID unplausibel');
        $credentialId = substr($d, 55, $laenge);
        $pos = 55 + $laenge;
        $cose = self::cbor($d, $pos);
        if (!is_array($cose)) throw new WebAuthnFehler('öffentlicher Schlüssel nicht lesbar');
        [$pem, $alg] = self::coseZuPem($cose);

        return ['credentialId' => self::b64url($credentialId), 'publicKey' => $pem, 'algorithmus' => $alg, 'zaehler' => $auth['zaehler']];
    }

    /**
     * @param string $publicKeyPem  gespeicherter Schlüssel des Credentials
     * @param int    $zaehlerAlt    gespeicherter Signaturzähler
     * @return int   neuer Signaturzähler
     */
    public static function anmeldung(string $clientDataJson, string $authenticatorData, string $signatur, string $challenge,
                                     string $origin, string $rpId, string $publicKeyPem, int $zaehlerAlt): int
    {
        self::clientDaten($clientDataJson, 'webauthn.get', $challenge, $origin);
        $auth = self::authDaten($authenticatorData, $rpId);

        $schluessel = openssl_pkey_get_public($publicKeyPem);
        if ($schluessel === false) throw new WebAuthnFehler('gespeicherter Schlüssel nicht lesbar');
        $ok = openssl_verify($authenticatorData . hash('sha256', $clientDataJson, true), $signatur, $schluessel, OPENSSL_ALGO_SHA256);
        if ($ok !== 1) throw new WebAuthnFehler('Signatur stimmt nicht');

        // Zähler: zählt der Authenticator (alt oder neu > 0), muss er steigen — sonst wurde der Schlüssel kopiert
        if (($zaehlerAlt > 0 || $auth['zaehler'] > 0) && $auth['zaehler'] <= $zaehlerAlt) {
            throw new WebAuthnFehler('Signaturzähler ist nicht gestiegen (' . $auth['zaehler'] . ' ≤ ' . $zaehlerAlt . ')');
        }
        return $auth['zaehler'];
    }

    /** clientDataJSON: Art, Challenge und Origin müssen stimmen. */
    private static function clientDaten(string $json, string $art, string $challenge, string $origin): void
    {
        $c = json_decode($json, true);
        if (!is_array($c)) throw new WebAuthnFehler('clientDataJSON nicht lesbar');
        if (($c['type'] ?? null) !== $art) throw new WebAuthnFehler('falsche Art: ' . (is_string($c['type'] ?? null) ? $c['type'] : '?'));
        if ($challenge === '' || !is_string($c['challenge'] ?? null) || !hash_equals($challenge, rtrim($c['challenge'], '='))) {
            throw new WebAuthnFehler('Challenge stimmt nicht');
        }
        if (!is_string($c['origin'] ?? null) || !hash_equals($origin, $c['origin'])) {
            throw new WebAuthnFehler('Origin stimmt nicht: ' . (is_string($c['origin'] ?? null) ? substr($c['origin'], 0, 80) : '?'));
        }
        if (!empty($c['crossOrigin'])) throw new WebAuthnFehler('eingebettet von fremder Seite');
    }

    /** authenticatorData: rpIdHash (32) | Flags (1) | Zähler (4) | … — Host, „anwesend“ und „geprüft“ müssen stimmen. */
    private static function authDaten(string $d, string $rpId): array
    {
        if (strlen($d) < 37) throw new WebAuthnFehler('authenticatorData zu kurz');
        if (!hash_equals(hash('sha256', $rpId, true), substr($d, 0, 32))) throw new WebAuthnFehler('rpIdHash stimmt nicht');
        $flags = ord($d[32]);
        if (!($flags & 0x01)) throw new WebAuthnFehler('Benutzer nicht anwesend');
        if (!($flags & 0x04)) throw new WebAuthnFehler('Benutzer nicht geprüft (Touch ID / Code fehlt)');
        return ['flags' => $flags, 'zaehler' => unpack('N', substr($d, 33, 4))[1]];
    }

    /** COSE-Schlüssel (ES256 auf P-256 oder RS256) → [PEM, Algorithmus]. */
    private static function coseZuPem(array $k): array
    {
        $kty = $k[1] ?? null;
        $alg = $k[3] ?? null;
        if ($kty === 2 && $alg === self::ES256) {
            $x = $k[-2] ?? '';
            $y = $k[-3] ?? '';
            if (($k[-1] ?? null) !== 1 || !is_string($x) || !is_string($y) || strlen($x) !== 32 || strlen($y) !== 32) {
                throw new WebAuthnFehler('ES256-Schlüssel nicht auf P-256');
            }
            // SubjectPublicKeyInfo für id-ecPublicKey / prime256v1 mit unkomprimiertem Punkt
            $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . "\x04" . $x . $y;
        } elseif ($kty === 3 && $alg === self::RS256) {
            $n = $k[-1] ?? '';
            $e = $k[-2] ?? '';
            if (!is_string($n) || !is_string($e) || strlen($n) < 256 || strlen($e) < 1 || strlen($e) > 8) {
                throw new WebAuthnFehler('RS256-Schlüssel unplausibel (mindestens 2048 Bit)');
            }
            $rsa = self::der(0x30, self::derZahl($n) . self::derZahl($e));
            $der = self::der(0x30, hex2bin('300d06092a864886f70d0101010500') . self::der(0x03, "\x00" . $rsa));
        } else {
            throw new WebAuthnFehler('Algorithmus nicht erlaubt (nur ES256, RS256)');
        }
        $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
        if (openssl_pkey_get_public($pem) === false) throw new WebAuthnFehler('öffentlicher Schlüssel ungültig');
        return [$pem, $alg];
    }

    private static function der(int $typ, string $inhalt): string
    {
        $l = strlen($inhalt);
        if ($l < 128) $kopf = chr($l);
        elseif ($l < 256) $kopf = "\x81" . chr($l);
        else $kopf = "\x82" . pack('n', $l);
        return chr($typ) . $kopf . $inhalt;
    }

    private static function derZahl(string $bytes): string
    {
        $bytes = ltrim($bytes, "\x00");
        if ($bytes === '' || (ord($bytes[0]) & 0x80)) $bytes = "\x00" . $bytes;
        return self::der(0x02, $bytes);
    }

    /**
     * Kleiner CBOR-Leser (RFC 8949) für attestationObject und COSE-Schlüssel: Zahlen, Byte- und Textfolgen,
     * Listen, Maps, true/false/null. Unbestimmte Längen und Gleitkommazahlen kommen dort nicht vor → Ablehnung.
     */
    public static function cbor(string $d, int &$pos, int $tiefe = 0)
    {
        if ($tiefe > 8) throw new WebAuthnFehler('CBOR zu tief verschachtelt');
        $b = self::cborBytes($d, $pos, 1);
        $typ = ord($b) >> 5;
        $info = ord($b) & 0x1f;
        if ($info < 24) $n = $info;
        elseif ($info === 24) $n = ord(self::cborBytes($d, $pos, 1));
        elseif ($info === 25) $n = unpack('n', self::cborBytes($d, $pos, 2))[1];
        elseif ($info === 26) $n = unpack('N', self::cborBytes($d, $pos, 4))[1];
        elseif ($info === 27) $n = unpack('J', self::cborBytes($d, $pos, 8))[1];
        else throw new WebAuthnFehler('CBOR: Längenangabe nicht unterstützt');
        if ($n < 0) throw new WebAuthnFehler('CBOR: Zahl zu groß');

        switch ($typ) {
            case 0: return $n;
            case 1: return -1 - $n;
            case 2:
            case 3: return self::cborBytes($d, $pos, $n);
            case 4:
                $liste = [];
                for ($i = 0; $i < $n; $i++) $liste[] = self::cbor($d, $pos, $tiefe + 1);
                return $liste;
            case 5:
                $map = [];
                for ($i = 0; $i < $n; $i++) {
                    $k = self::cbor($d, $pos, $tiefe + 1);
                    if (!is_int($k) && !is_string($k)) throw new WebAuthnFehler('CBOR: Schlüsseltyp nicht unterstützt');
                    $map[$k] = self::cbor($d, $pos, $tiefe + 1);
                }
                return $map;
            case 6: return self::cbor($d, $pos, $tiefe + 1);   // Tag: Inhalt nehmen
            default:
                if ($info === 20) return false;
                if ($info === 21) return true;
                if ($info === 22 || $info === 23) return null;
                throw new WebAuthnFehler('CBOR: Wert nicht unterstützt');
        }
    }

    private static function cborBytes(string $d, int &$pos, int $n): string
    {
        if ($n < 0 || $pos + $n > strlen($d)) throw new WebAuthnFehler('CBOR: Daten zu kurz');
        $teil = substr($d, $pos, $n);
        $pos += $n;
        return $teil;
    }
}
