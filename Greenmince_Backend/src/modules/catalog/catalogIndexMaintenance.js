import CatalogMedia from '../../models/CatalogMedia.js';
import CatalogRequestReceipt from '../../models/CatalogRequestReceipt.js';

const targets = [CatalogMedia, CatalogRequestReceipt];

export function parseCatalogIndexArguments(argv) {
  const allowed = new Set(['--inspect', '--create', '--confirm-create']);
  for (const argument of argv) {
    if (!allowed.has(argument) && !argument.startsWith('--database=')) {
      throw new Error('Unsupported argument.');
    }
  }
  const options = new Set(argv);
  if (
    argv.filter((value) => value === '--inspect').length > 1 ||
    argv.filter((value) => value === '--create').length > 1 ||
    argv.filter((value) => value.startsWith('--database=')).length !== 1
  ) {
    throw new Error('Duplicate or ambiguous index maintenance arguments are not allowed.');
  }
  const databaseArg = argv.find((value) => value.startsWith('--database='));
  const database = databaseArg?.slice('--database='.length);
  const inspect = options.has('--inspect');
  const create = options.has('--create');
  if (inspect === create || !database || !/^[A-Za-z0-9_-]{1,63}$/u.test(database)) {
    throw new Error('Use exactly one of --inspect or --create and specify --database=<name>.');
  }
  if (create && !options.has('--confirm-create')) {
    throw new Error('Index creation requires the explicit --confirm-create operator flag.');
  }
  if (!create && options.has('--confirm-create')) {
    throw new Error('--confirm-create is only valid with --create.');
  }
  return { database, create };
}

function indexes(model) {
  return model.schema.indexes().map(([key, options]) => ({
    name:
      options.name ??
      Object.entries(key)
        .map(([field, direction]) => `${field}_${direction}`)
        .join('_'),
    key,
    unique: options.unique === true,
    expireAfterSeconds: options.expireAfterSeconds,
  }));
}

function equivalent(actual, expected) {
  return (
    JSON.stringify(actual.key) === JSON.stringify(expected.key) &&
    Boolean(actual.unique) === expected.unique &&
    actual.expireAfterSeconds === expected.expireAfterSeconds
  );
}

export function createCatalogIndexMaintenance({ models = targets, database } = {}) {
  if (!database || typeof database.collection !== 'function') {
    throw new TypeError('A connected database is required.');
  }

  async function inspect() {
    const report = [];
    for (const model of models) {
      let actual;
      try {
        actual = await database.collection(model.collection.name).listIndexes().toArray();
      } catch (error) {
        if (error?.code !== 26 && error?.codeName !== 'NamespaceNotFound') throw error;
        actual = [];
      }
      const expected = indexes(model);
      const byName = new Map(actual.map((index) => [index.name, index]));
      const missing = [];
      const incompatible = [];
      for (const index of expected) {
        const found =
          byName.get(index.name) ??
          actual.find((candidate) => JSON.stringify(candidate.key) === JSON.stringify(index.key));
        if (!found) missing.push(index);
        else if (!equivalent(found, index)) incompatible.push({ expected: index, actual: found });
      }
      report.push({ collection: model.collection.name, expected, missing, incompatible });
    }
    return report;
  }

  async function create() {
    const before = await inspect();
    const conflicts = before.flatMap(({ collection, incompatible }) =>
      incompatible.map((entry) => ({ collection, ...entry })),
    );
    if (conflicts.length) {
      const error = new Error(
        'Existing catalog index definitions conflict with model definitions.',
      );
      error.code = 'CATALOG_INDEX_CONFLICT';
      error.conflicts = conflicts;
      throw error;
    }

    for (const model of models) {
      for (const index of indexes(model).filter((candidate) => candidate.unique)) {
        const groupKey = Object.fromEntries(
          Object.keys(index.key).map((field) => [field, `$${field}`]),
        );
        const duplicates = await database
          .collection(model.collection.name)
          .aggregate([
            { $group: { _id: groupKey, count: { $sum: 1 } } },
            { $match: { count: { $gt: 1 } } },
            { $limit: 1 },
          ])
          .toArray();
        if (duplicates.length) {
          const error = new Error(
            `Duplicate values prevent unique index creation for ${model.collection.name}.${index.name}.`,
          );
          error.code = 'CATALOG_INDEX_DUPLICATES';
          error.collection = model.collection.name;
          error.indexName = index.name;
          throw error;
        }
      }
    }

    for (const model of models) await model.createIndexes();
    const after = await inspect();
    const failures = after.flatMap(({ collection, missing, incompatible }) => [
      ...missing.map((index) => ({ collection, name: index.name, reason: 'missing' })),
      ...incompatible.map((index) => ({
        collection,
        name: index.expected.name,
        reason: 'incompatible',
      })),
    ]);
    if (failures.length) {
      const error = new Error(
        'Catalog indexes did not match the declared definitions after creation.',
      );
      error.code = 'CATALOG_INDEX_VERIFICATION_FAILED';
      error.failures = failures;
      throw error;
    }
    return after;
  }

  return { inspect, create };
}

export function getDeclaredCatalogIndexes() {
  return targets.flatMap(indexes);
}
