// The emails the test server would have sent: wrangler dev writes each one to files and logs their paths.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

// set by test/run.mjs: the test server's log
export const LOG = process.env.LOCODECK_TEST_LOG;

// The emails to `address` the server would have sent so far, oldest first.
export function emailsTo(address) {
  const emails = [];
  for (const entry of readFileSync(LOG, "utf8").split("send_email binding called with MessageBuilder:").slice(1)) {
    const field = (name) => new RegExp(`^${name}: (.*)$`, "m").exec(entry)?.[1].trim() ?? "";
    if (field("To") !== address || !existsSync(field("HTML"))) continue;
    emails.push({ from: field("From"), subject: field("Subject"), text: readFileSync(field("Text"), "utf8"), html: readFileSync(field("HTML"), "utf8") });
  }
  return emails;
}
export async function waitForEmails(address, count) {
  for (let i = 0; i < 100; i++) {
    const emails = emailsTo(address);
    if (emails.length >= count) return emails;
    await delay(100);
  }
  assert.fail(`no email number ${count} to ${address}`);
}
