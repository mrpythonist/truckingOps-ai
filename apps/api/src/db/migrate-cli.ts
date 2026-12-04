import '../loadEnv';
import { migrateDown, migrateUp } from './migrate';

async function main(): Promise<void> {
  const command = process.argv[2];
  if (command === 'up') {
    const ran = await migrateUp();
    // eslint-disable-next-line no-console
    console.log(ran.length === 0 ? 'No pending migrations.' : `Applied: ${ran.join(', ')}`);
  } else if (command === 'down') {
    const rolledBack = await migrateDown();
    // eslint-disable-next-line no-console
    console.log(`Rolled back: ${rolledBack}`);
  } else {
    // eslint-disable-next-line no-console
    console.error('Usage: migrate-cli.ts up|down');
    process.exit(1);
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
