const major = Number(process.versions.node.split('.')[0]);
if (major !== 24) {
  console.error(`Node 24 LTS required; received ${process.version}`);
  process.exit(1);
}
console.log(`runtime OK ${process.version}`);

