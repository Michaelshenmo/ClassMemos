import fs from 'node:fs';

const version = process.argv[2];
if (!version) {
  console.error('Usage: node scripts/set-build-version.mjs <version>');
  process.exit(1);
}

for (const file of ['package.json', 'package-lock.json']) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.version = version;
  if (data.packages?.['']) data.packages[''].version = version;
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

console.log(`Set build version to ${version}`);
