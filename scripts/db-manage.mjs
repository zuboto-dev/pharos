import { PharosStore } from '../apps/server/dist/db.js';
import { createDemoSeed } from '../apps/server/dist/seed.js';

const cmd = process.argv[2];
const arg = process.argv[3];

if (cmd === 'backup') {
  const store = new PharosStore();
  try {
    const file = store.backupDatabase(7);
    console.log(`Backup saved: ${file}`);
    console.log(`Total backups kept: ${store.listBackups().length}`);
  } finally {
    store.close();
  }
} else if (cmd === 'list') {
  const store = new PharosStore();
  try {
    const backups = store.listBackups();
    if (backups.length === 0) {
      console.log('No backups found.');
    } else {
      for (const b of backups) console.log(b);
    }
  } finally {
    store.close();
  }
} else if (cmd === 'restore') {
  if (!arg) {
    console.error('Usage: pnpm db:restore <path-to-backup.db>');
    process.exit(1);
  }
  const res = PharosStore.restoreDatabase(arg);
  console.log(`Restored database from: ${res.restoredFrom}`);
  if (res.safetyBackupPath) {
    console.log(`Previous database saved at: ${res.safetyBackupPath}`);
  }
} else if (cmd === 'reset') {
  const store = new PharosStore();
  try {
    if (store.countProjects() > 0) {
      const saved = store.backupDatabase(14);
      console.log(`Pre-reset backup saved: ${saved}`);
    }
    const seed = createDemoSeed();
    store.replaceWorkspace(seed.workspace, seed.starterFiles);
    console.log(`Reset ${store.paths.dbPath} to fictional example seed.`);
  } finally {
    store.close();
  }
} else {
  console.error('Usage: node scripts/db-manage.mjs <backup|list|restore <file>|reset>');
  process.exit(1);
}
