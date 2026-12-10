const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = __dirname;
const marker = '/*__SPEC_NAVIGATOR_DESKTOP_BRIDGE__*/';
const browserBuild = path.join(root, 'Spec_Navigator.html');
const desktopDirectory = path.join(root, 'desktop-dist');
const desktopBuild = path.join(desktopDirectory, 'index.html');

async function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const tauriConfig = JSON.parse(fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const cargoManifest = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const cargoVersion = cargoManifest.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (pkg.version !== tauriConfig.version || pkg.version !== cargoVersion) {
    throw new Error(`Version mismatch: package=${pkg.version}, Tauri=${tauriConfig.version}, Cargo=${cargoVersion}`);
  }
  const result = await esbuild.build({
    entryPoints:[path.join(root, 'desktop', 'desktop-bridge.js')],
    bundle:true,
    format:'iife',
    platform:'browser',
    target:'es2021',
    minify:true,
    write:false
  });
  const bridge = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const html = fs.readFileSync(browserBuild, 'utf8');
  if (!html.includes(marker)) throw new Error(`Missing desktop bridge marker: ${marker}`);
  fs.mkdirSync(desktopDirectory, {recursive:true});
  fs.writeFileSync(desktopBuild, html.replace(marker, () => bridge));
  console.log(`${desktopBuild}\n${fs.statSync(desktopBuild).size} bytes`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
