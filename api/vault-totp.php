<?php
/**
 * api/vault-totp.php (aus der Show-Verwaltung übernommen, 15.12.2026) — Zeitbasierte Einmalcodes (RFC 6238) für die zweite Anmeldestufe.
 *
 * SHA-1, 6 Ziffern, 30 Sekunden je Schritt — das, was Google Authenticator, 1Password und
 * die anderen Code-Apps ohne weitere Angaben erwarten. Geprüft wird der laufende Schritt
 * und je einer davor und danach (Uhren gehen nie ganz gleich).
 *
 * Kein Zustand: Welche Schritte schon verbraucht sind, merkt sich der Aufrufer
 * (api/vault-lib.php, Spalte LastStep) — pruefe() liefert dafür den Schritt zurück.
 */
final class Totp
{
    public const SCHRITT_SEKUNDEN = 30;
    public const ZIFFERN = 6;
    private const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

    /** Neues Geheimnis: 20 Zufallsbytes (160 Bit, wie RFC 4226 empfiehlt) als Base32 (32 Zeichen). */
    public static function neuesGeheimnis(): string
    {
        return self::base32Encode(random_bytes(20));
    }

    /** Der Code eines Zeitschritts (Schritt = Unixzeit / 30). */
    public static function code(string $geheimnisBase32, int $schritt): string
    {
        $schluessel = self::base32Decode($geheimnisBase32);
        $hmac = hash_hmac('sha1', pack('J', $schritt), $schluessel, true);
        $versatz = ord($hmac[19]) & 0x0f;
        $zahl = ((ord($hmac[$versatz]) & 0x7f) << 24)
              | (ord($hmac[$versatz + 1]) << 16)
              | (ord($hmac[$versatz + 2]) << 8)
              |  ord($hmac[$versatz + 3]);
        return str_pad((string)($zahl % (10 ** self::ZIFFERN)), self::ZIFFERN, '0', STR_PAD_LEFT);
    }

    /**
     * Prüft einen eingegebenen Code. Liefert den Zeitschritt, zu dem er passt, sonst null.
     * Schritte bis einschließlich $verbrauchtBis zählen nicht (ein Code gilt nur einmal).
     * Alle drei Schritte werden immer gerechnet und zeitsicher verglichen.
     */
    public static function pruefe(string $geheimnisBase32, string $eingabe, int $verbrauchtBis = 0, ?int $jetzt = null): ?int
    {
        $eingabe = preg_replace('/\s+/', '', $eingabe) ?? '';
        if (!preg_match('/^\d{' . self::ZIFFERN . '}$/', $eingabe)) return null;
        $aktuell = intdiv($jetzt ?? time(), self::SCHRITT_SEKUNDEN);
        $treffer = null;
        foreach ([-1, 0, 1] as $d) {
            $schritt = $aktuell + $d;
            $passt = hash_equals(self::code($geheimnisBase32, $schritt), $eingabe);
            if ($passt && $schritt > $verbrauchtBis && $treffer === null) $treffer = $schritt;
        }
        return $treffer;
    }

    /** Adresse für den QR-Code der Code-App (otpauth://totp/Aussteller:Konto?secret=…&issuer=…). */
    public static function otpauthUrl(string $geheimnisBase32, string $konto, string $aussteller): string
    {
        $marke = rawurlencode($aussteller) . ':' . rawurlencode($konto);
        return 'otpauth://totp/' . $marke
            . '?secret=' . $geheimnisBase32
            . '&issuer=' . rawurlencode($aussteller)
            . '&algorithm=SHA1&digits=' . self::ZIFFERN . '&period=' . self::SCHRITT_SEKUNDEN;
    }

    public static function base32Encode(string $bytes): string
    {
        $bits = '';
        foreach (str_split($bytes) as $b) $bits .= str_pad(decbin(ord($b)), 8, '0', STR_PAD_LEFT);
        $aus = '';
        foreach (str_split($bits, 5) as $teil) $aus .= self::ALPHABET[bindec(str_pad($teil, 5, '0'))];
        return $aus;
    }

    public static function base32Decode(string $text): string
    {
        $text = strtoupper(preg_replace('/[\s=-]+/', '', $text) ?? '');
        $bits = '';
        foreach (str_split($text) as $z) {
            $wert = strpos(self::ALPHABET, $z);
            if ($wert === false) throw new \InvalidArgumentException('Geheimnis ist kein gültiges Base32');
            $bits .= str_pad(decbin($wert), 5, '0', STR_PAD_LEFT);
        }
        $aus = '';
        foreach (str_split($bits, 8) as $teil) if (strlen($teil) === 8) $aus .= chr(bindec($teil));
        return $aus;
    }
}
