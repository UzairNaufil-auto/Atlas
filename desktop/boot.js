// Must be the first import of main.js. An installed app keeps your data in your
// user folder, never beside the program files, and ignores any .env lying around.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

if (app.isPackaged) {
  process.env.ATLAS_PACKAGED = '1';
  process.env.ATLAS_HOME = app.getPath('userData');
  process.env.ATLAS_DEFAULT_WORKSPACE = path.join(app.getPath('documents'), 'Atlas');
  fs.mkdirSync(process.env.ATLAS_HOME, { recursive: true });
}
