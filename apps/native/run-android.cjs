const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');

const executableExtension = process.platform === 'win32' ? '.exe' : '';
const java = 'java' + executableExtension;
const javac = 'javac' + executableExtension;

function findJavaHome(command) {
  const result = spawnSync(command, ['-XshowSettings:properties', '-version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) return undefined;

  const version = Number(/^\s*java\.specification\.version\s*=\s*(\d+)\s*$/m.exec(result.stderr)?.[1]);
  const home = /^\s*java\.home\s*=\s*(.+)$/m.exec(result.stderr)?.[1]?.trim();
  if (version >= 21 && version <= 24 && home && existsSync(path.join(home, 'bin', javac))) return home;
  return undefined;
}

const configuredHome = process.env.JAVA_HOME;
const javaHome = (configuredHome && findJavaHome(path.join(configuredHome, 'bin', java))) || findJavaHome(java);
if (!javaHome) {
  console.error('This Android build needs JDK 21–24. Set JAVA_HOME to a supported JDK or put its bin directory on PATH.');
  process.exitCode = 1;
} else {
  const capacitor = require.resolve('@capacitor/cli/bin/capacitor');
  const run = spawnSync(process.execPath, [capacitor, 'run', 'android', ...process.argv.slice(2)], {
    cwd: __dirname,
    env: { ...process.env, JAVA_HOME: javaHome },
    stdio: 'inherit',
  });
  if (run.error) console.error(run.error.message);
  process.exitCode = run.status ?? 1;
}
