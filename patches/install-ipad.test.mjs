import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { universalXcodeProject, universalPlist, installUniversalIPad } from "./install-ipad.mjs";

test("changes only iPhone device family, and is idempotent", () => {
  const input = 'TARGETED_DEVICE_FAMILY = 1;\nTARGETED_DEVICE_FAMILY = "1";\nTARGETED_DEVICE_FAMILY = 4;\nOTHER = 1;';
  const expected = 'TARGETED_DEVICE_FAMILY = "1,2";\nTARGETED_DEVICE_FAMILY = "1,2";\nTARGETED_DEVICE_FAMILY = 4;\nOTHER = 1;';
  assert.equal(universalXcodeProject(input), expected);
  assert.equal(universalXcodeProject(expected), expected);
  assert.throws(() => universalXcodeProject("OTHER = 1;"));
});

test("preserves iPhone orientations; allows all four on iPad without full-screen compatibility", () => {
  const input = '<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n\t<key>UISupportedInterfaceOrientations</key>\n\t<array><string>UIInterfaceOrientationPortrait</string></array>\n\t<key>UIRequiresFullScreen</key>\n\t<true/>\n\t<key>UISupportedInterfaceOrientations~ipad</key>\n\t<array><string>UIInterfaceOrientationPortrait</string></array>\n</dict>\n</plist>\n';
  const result = universalPlist(input);
  assert.match(result, /<key>UISupportedInterfaceOrientations<\/key>\n\t<array><string>UIInterfaceOrientationPortrait<\/string><\/array>/);
  assert.doesNotMatch(result, /UIRequiresFullScreen/);
  for (const name of ["Portrait", "PortraitUpsideDown", "LandscapeLeft", "LandscapeRight"]) assert.match(result, new RegExp("UIInterfaceOrientation" + name + "</string>"));
  assert.equal(result.match(/UISupportedInterfaceOrientations~ipad/g).length, 1);
  assert.equal(universalPlist(result), result);
});

test("patches the native Xcode project and both plists, and syncs the source spec", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "peach-ipad-"));
  try {
    const apple = path.join(root, "src-tauri/gen/apple");
    fs.mkdirSync(path.join(apple, "open-grind.xcodeproj"), {recursive: true});
    fs.mkdirSync(path.join(apple, "open-grind_iOS"), {recursive: true});
    const project = path.join(apple, "open-grind.xcodeproj/project.pbxproj");
    const spec = path.join(apple, "project.yml");
    const plists = [path.join(root, "src-tauri/Info.ios.plist"), path.join(apple, "open-grind_iOS/Info.plist")];
    fs.writeFileSync(project, 'TARGETED_DEVICE_FAMILY = 1;\n');
    fs.writeFileSync(spec, 'settings:\n  TARGETED_DEVICE_FAMILY: "1"\n');
    for (const p of plists) fs.writeFileSync(p, '<plist version="1.0">\n<dict>\n</dict>\n</plist>\n');
    installUniversalIPad(root);
    assert.match(fs.readFileSync(project, "utf8"), /"1,2"/);
    assert.match(fs.readFileSync(spec, "utf8"), /"1,2"/);
    for (const p of plists) assert.match(fs.readFileSync(p, "utf8"), /UISupportedInterfaceOrientations~ipad/);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
