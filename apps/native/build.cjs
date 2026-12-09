const { execFileSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const path = require('node:path');

for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(path.join(__dirname, '../..', file));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

let apiOrigin = null;
if (process.env.NATIVE_API_ORIGIN) {
  const url = new URL(process.env.NATIVE_API_ORIGIN);
  if (url.protocol !== 'https:' || url.username || url.password || url.href !== url.origin + '/') {
    throw new Error('NATIVE_API_ORIGIN must be an HTTPS origin without credentials or a path');
  }
  apiOrigin = url.origin;
}

execFileSync(process.execPath, [require.resolve('@angular/cli/bin/ng.js'), 'build', '--configuration', 'native'], {
  cwd: path.join(__dirname, '../mobile'),
  stdio: 'inherit',
});
const webDir = path.join(__dirname, 'dist/browser');
writeFileSync(path.join(webDir, 'poweron-native.json'), JSON.stringify({ apiOrigin }));
