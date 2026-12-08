const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { verifyLinuxFastPaste } = require("../../scripts/afterPack");

function makeBinDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterpack-bin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const FULL =
  "\0paste-v1 selection-copy-v1\0 portal-keysym-v1 portal-cancel-v1\0 atspi-selection-v1\0";

test("passes when the Linux fast-paste helper has AT-SPI and portal support", (t) => {
  const dir = makeBinDir(t);
  fs.writeFileSync(path.join(dir, "linux-fast-paste"), FULL);
  assert.doesNotThrow(() => verifyLinuxFastPaste(dir));
});

test("fails when the Linux fast-paste helper is missing", (t) => {
  const dir = makeBinDir(t);
  assert.throws(() => verifyLinuxFastPaste(dir), /missing .*linux-fast-paste/);
});

test("fails when the helper was built without AT-SPI", (t) => {
  const dir = makeBinDir(t);
  fs.writeFileSync(path.join(dir, "linux-fast-paste"), "paste-v1 portal-keysym-v1");
  assert.throws(() => verifyLinuxFastPaste(dir), /without atspi-selection-v1/);
});

test("fails when the helper was built without portal support", (t) => {
  const dir = makeBinDir(t);
  fs.writeFileSync(path.join(dir, "linux-fast-paste"), "paste-v1 atspi-selection-v1");
  assert.throws(() => verifyLinuxFastPaste(dir), /without portal-keysym-v1/);
});
