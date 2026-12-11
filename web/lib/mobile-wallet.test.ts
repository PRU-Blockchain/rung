// node --test lib/*.test.ts: phone browsers, the wallets' browse links and the buy page's query (lib/mobile-wallet.ts).

import assert from "node:assert/strict";
import { test } from "node:test";

import { buyPageUrl, buyQueryInputs, isMobileBrowser, walletBrowseUrl } from "./mobile-wallet.ts";

const MINT = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const MAX = 2_000_000_000n; // 2 SOL

const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IPAD_AS_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

test("phones and tablets are mobile; desktops are not", () => {
  assert.equal(isMobileBrowser(ANDROID, 5), true);
  assert.equal(isMobileBrowser(IPHONE, 5), true);
  assert.equal(isMobileBrowser("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", 5), true);
  assert.equal(isMobileBrowser(IPAD_AS_MAC, 5), true);
  assert.equal(isMobileBrowser(IPAD_AS_MAC, 0), false);
  assert.equal(isMobileBrowser(WINDOWS, 0), false);
  assert.equal(isMobileBrowser(WINDOWS, 10), false);
  assert.equal(isMobileBrowser("", 0), false);
});

test("the browse links follow the wallets' docs", () => {
  const page = `https://rungbot.xyz/?mint=${MINT}&amount=0.05`;
  const origin = "https://rungbot.xyz";
  assert.equal(
    walletBrowseUrl("phantom", page, origin),
    `https://phantom.com/ul/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(origin)}`,
  );
  assert.equal(
    walletBrowseUrl("solflare", page, origin),
    `https://solflare.com/ul/v1/browse/${encodeURIComponent(page)}?ref=${encodeURIComponent(origin)}`,
  );
  assert.ok(!walletBrowseUrl("phantom", page, origin).includes("&amount"));
});

test("the page link carries a valid token and amount only", () => {
  assert.equal(buyPageUrl("https://rungbot.xyz", "/", MINT, "0.05"), `https://rungbot.xyz/?mint=${MINT}&amount=0.05`);
  assert.equal(buyPageUrl("https://rungbot.xyz", "/buy", "", "0,05"), "https://rungbot.xyz/buy?amount=0.05");
  assert.equal(buyPageUrl("https://rungbot.xyz", "/", "not a token", "abc"), "https://rungbot.xyz/");
  assert.equal(buyPageUrl("https://rungbot.xyz", "/", `https://pump.fun/coin/${MINT}`, ""), `https://rungbot.xyz/?mint=${MINT}`);
});

test("the query fills the form: a valid mint, an amount within the maximum", () => {
  assert.deepEqual(buyQueryInputs(`?mint=${MINT}&amount=0.05`, MAX), { mint: MINT, amount: "0.05" });
  assert.deepEqual(buyQueryInputs(`?amount=0,5`, MAX), { amount: "0.5" });
  assert.deepEqual(buyQueryInputs(`?amount=9`, MAX), { amount: "2" });
  assert.deepEqual(buyQueryInputs(`?mint=nope&amount=-1&x=1`, MAX), {});
  assert.deepEqual(buyQueryInputs(`?amount=0`, MAX), {});
  assert.deepEqual(buyQueryInputs("", MAX), {});
});
