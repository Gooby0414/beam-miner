// SPDX-License-Identifier: GPL-3.0-or-later
// Where Windows really is. %SystemRoot% and %windir% can be changed for one user by any program running as that user, so
// Windows is asked for its own SystemRoot link instead.
const fs = require('node:fs');
const path = require('node:path');

const WINDIR = (() => {
  if (process.platform === 'win32') {
    try { const p = fs.realpathSync.native('\\\\?\\GLOBALROOT\\SystemRoot'); if (/^[A-Za-z]:\\[^\\]+$/.test(p)) return p; } catch { /* use the usual place */ }
  }
  return 'C:\\Windows';
})();
const sys32 = (...p) => path.join(WINDIR, 'System32', ...p);
const POWERSHELL = sys32('WindowsPowerShell', 'v1.0', 'powershell.exe');

module.exports = { WINDIR, sys32, POWERSHELL };
