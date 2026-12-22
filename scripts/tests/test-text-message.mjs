/**
 * scripts/tests/test-text-message.mjs
 * phoneForText / smsHref (src/core/text-message.js): the 💬 links that open the device's Messages app
 * with a prepared text. Apple devices join the body with "&body=", Android with "?body=".
 *
 * Run:  node scripts/tests/test-text-message.mjs
 */

import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const { phoneForText, smsHref } = await import(pathToFileURL(resolve(here, "../../src/core/text-message.js")).href);

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36";

let count = 0;
const test = (name, fn) => { fn(); count++; console.log(`  ok - ${name}`); };

test("US numbers in any spelling become +1 and ten digits", () => {
    assert.equal(phoneForText("+1 (626) 533-0133"), "+16265330133");
    assert.equal(phoneForText("626.533.0133"), "+16265330133");
    assert.equal(phoneForText("16265330133"), "+16265330133");
});
test("international numbers keep their country code", () => {
    assert.equal(phoneForText("+49 170 1234567"), "+491701234567");
});
test("no usable number gives an empty string", () => {
    for (const v of ["", null, undefined, "-", "533-0133", "1234567890123456"]) assert.equal(phoneForText(v), "");
    assert.equal(smsHref("", "Hi", IPHONE), "");
});
test("without a text the link is just the number", () => {
    assert.equal(smsHref("(626) 533-0133", "", MAC), "sms:+16265330133");
});
test("Apple devices get &body=, Android ?body=, the text is encoded", () => {
    const body = "Hi Brian,\nTenor 1 & warm-up @ 9:30?";
    const enc = encodeURIComponent(body);
    assert.equal(smsHref("6265330133", body, IPHONE), `sms:+16265330133&body=${enc}`);
    assert.equal(smsHref("6265330133", body, MAC), `sms:+16265330133&body=${enc}`);
    assert.equal(smsHref("6265330133", body, ANDROID), `sms:+16265330133?body=${enc}`);
    assert.ok(!enc.includes("&") && !enc.includes("\n"));
});

console.log(`text-message: ${count} tests passed`);
