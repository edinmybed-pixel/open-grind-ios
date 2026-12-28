// Make the custom Peach app universal; retain iPhone settings and use native iPad windows.
import fs from "node:fs";
import path from "node:path";

const orientations = [
  "UIInterfaceOrientationPortrait",
  "UIInterfaceOrientationPortraitUpsideDown",
  "UIInterfaceOrientationLandscapeLeft",
  "UIInterfaceOrientationLandscapeRight",
];

export function universalXcodeProject(source) {
  let count = 0;
  const updated = source.replace(/(\bTARGETED_DEVICE_FAMILY\s*=\s*)(?:"([^"]+)"|([^;]+))\s*;/g, (whole, prefix, quoted, bare) => {
    const families = (quoted ?? bare).split(",").map(v => v.trim());
    if (!families.includes("1") || families.some(v => !["1", "2"].includes(v))) return whole;
    count++;
    return prefix + '"1,2";';
  });
  if (!count) throw new Error("No iPhone app TARGETED_DEVICE_FAMILY setting found in upstream Xcode project");
  return updated;
}

export function universalPlist(source) {
  const cleaned = source
    .replace(/^[ \t]*<key>UIRequiresFullScreen<\/key>\s*<(?:true|false)\s*\/>[ \t]*(?:\r?\n|$)/gm, "")
    .replace(/^[ \t]*<key>UISupportedInterfaceOrientations~ipad<\/key>\s*<array>[\s\S]*?<\/array>[ \t]*(?:\r?\n|$)/gm, "");
  const end = /<\/dict>\s*<\/plist>\s*$/;
  if (!end.test(cleaned)) throw new Error("Unexpected iOS Info.plist format");
  return cleaned.replace(end, '\t<key>UISupportedInterfaceOrientations~ipad</key>\n\t<array>\n' +
    orientations.map(v => '\t\t<string>' + v + '</string>').join('\n') +
    '\n\t</array>\n</dict>\n</plist>\n');
}

export function installUniversalIPad(root) {
  const apple = path.join(root, "src-tauri/gen/apple");
  const projects = fs.readdirSync(apple).filter(p => p.endsWith(".xcodeproj"));
  if (projects.length !== 1) throw new Error("Expected one upstream iOS Xcode project");
  const project = path.join(apple, projects[0], "project.pbxproj");
  fs.writeFileSync(project, universalXcodeProject(fs.readFileSync(project, "utf8")));
  // Tauri/XcodeGen may regenerate this project; keep its source spec in sync.
  for (const file of ["project.yml", "project.yaml"]) {
    const spec = path.join(apple, file);
    if (!fs.existsSync(spec)) continue;
    const source = fs.readFileSync(spec, "utf8");
    fs.writeFileSync(spec, source.replace(/^([ \t]*TARGETED_DEVICE_FAMILY:\s*)(?:"1(?:,\s*2)?"|'1(?:,\s*2)?'|1(?:,\s*2)?)([ \t]*(?:#.*)?)$/gm, '$1"1,2"$2'));
  }
  for (const rel of ["src-tauri/Info.ios.plist", "src-tauri/gen/apple/open-grind_iOS/Info.plist"]) {
    const file = path.join(root, rel);
    fs.writeFileSync(file, universalPlist(fs.readFileSync(file, "utf8")));
  }
  console.log("Peach native iPhone + iPad targeting configured");
}
