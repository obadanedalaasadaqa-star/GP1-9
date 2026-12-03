// Create a Nexus team admin key for /pos/admin, and print it once.
//   npm run admin:create -- "Obada"
// Runs against the DB in backend/.env. Only the key's SHA-256 is stored (S13).
// To revoke a key, delete its row in nexus_platform_admins.
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const prisma = require('../src/lib/prisma');
const { hashStoreKey } = require('../src/lib/storeKeys');

async function main() {
  const name = (process.argv[2] ?? '').trim();
  if (!name || name.length > 60) {
    console.error('Admin name must be 1 to 60 characters.\n\nUsage: npm run admin:create -- "<name>"');
    process.exit(1);
  }
  const key = `nxs_ak_${crypto.randomBytes(24).toString('hex')}`;
  const admin = await prisma.platformAdmin.create({ data: { name, keyHash: hashStoreKey(key) } });
  console.log(`Admin created: ${admin.name}`);
  console.log(`Admin id: ${admin.id}`);
  console.log(`Admin key (shown once, keep it in the password manager): ${key}`);
}

main()
  .catch((err) => {
    console.error('Could not create the admin:', err.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
