const fs = require('fs');
const path = require('path');

const [installerArgument, signatureArgument, outputArgument = 'latest-desktop.json'] = process.argv.slice(2);
if (!installerArgument || !signatureArgument) {
  throw new Error('Usage: node prepare-desktop-update.js <installer.exe> <installer.sig> [output.json]');
}

const root = __dirname;
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const changelog = JSON.parse(fs.readFileSync(path.join(root, 'changelog.json'), 'utf8'));
const currentRelease = changelog.find(entry => entry.version === pkg.version);
if (!currentRelease) throw new Error(`No changelog entry exists for v${pkg.version}.`);

const installerPath = path.resolve(installerArgument);
const signaturePath = path.resolve(signatureArgument);
const outputPath = path.resolve(outputArgument);
const filename = path.basename(installerPath);
const signature = fs.readFileSync(signaturePath, 'utf8').trim();
if (!fs.statSync(installerPath).size) throw new Error('The desktop installer is empty.');
if (!signature) throw new Error('The desktop updater signature is empty.');

const notes = [currentRelease.title, ...(currentRelease.notes || [])].filter(Boolean).join('\n\n');
const manifest = {
  version:pkg.version,
  notes,
  pub_date:new Date().toISOString(),
  platforms:{
    'windows-x86_64':{
      signature,
      url:`https://github.com/noahfgarrett/Spec-Navigator/releases/download/v${pkg.version}/${encodeURIComponent(filename)}`
    }
  }
};

fs.writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${outputPath}\n${fs.statSync(outputPath).size} bytes`);
