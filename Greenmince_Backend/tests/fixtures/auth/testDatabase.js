import mongoose from 'mongoose';

const ALLOWED_DATABASE = 'greenmince_auth_test';
let guardedTestUri;

export function assertRequiredAuthDatabase() {
  if (process.env.REQUIRE_AUTH_DB_TESTS === 'true' && !process.env.AUTH_TEST_MONGODB_URI) {
    throw new Error(
      'CI requires AUTH_TEST_MONGODB_URI; authentication database tests may not skip.',
    );
  }
}

export function validateTestDatabaseUri({ uri, nodeEnv = process.env.NODE_ENV } = {}) {
  if (nodeEnv !== 'test') throw new Error('Authentication database tests require NODE_ENV=test.');
  if (typeof uri !== 'string' || uri.length === 0)
    throw new Error('AUTH_TEST_MONGODB_URI is required.');
  if (uri.startsWith('mongodb+srv://'))
    throw new Error('SRV database targets are prohibited for tests.');
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('Invalid test database URI.');
  }
  const hosts = parsed.host.split(',');
  if (
    parsed.protocol !== 'mongodb:' ||
    hosts.length !== 1 ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.hash !== '' ||
    parsed.hostname !== '127.0.0.1' ||
    [...parsed.searchParams.keys()].some((key) => key !== 'replicaSet')
  ) {
    throw new Error('Test database must use the approved loopback MongoDB target.');
  }
  if (decodeURIComponent(parsed.pathname.slice(1)) !== ALLOWED_DATABASE)
    throw new Error('Test database name is not allowlisted.');
  if (parsed.searchParams.get('replicaSet') !== 'greenmince-test') {
    throw new Error('An isolated greenmince-test replica set is required.');
  }
  if (parsed.searchParams.getAll('replicaSet').length !== 1) {
    throw new Error('Exactly one replica set option is required for tests.');
  }
  return uri;
}

export function validateTestDatabaseTopology(topology, uri = process.env.AUTH_TEST_MONGODB_URI) {
  const safeUri = validateTestDatabaseUri({ uri, nodeEnv: 'test' });
  const parsed = new URL(safeUri);
  const expectedMember = `${parsed.hostname}:${parsed.port || '27017'}`;
  if (
    topology?.setName !== 'greenmince-test' ||
    topology?.isWritablePrimary !== true ||
    topology?.me !== expectedMember ||
    !Array.isArray(topology.hosts) ||
    topology.hosts.length !== 1 ||
    topology.hosts[0] !== expectedMember
  ) {
    throw new Error('Connected MongoDB topology is not the dedicated one-member test replica set.');
  }
  return true;
}

export async function connectTestDatabase(
  uri = process.env.AUTH_TEST_MONGODB_URI,
  { monitorCommands = false } = {},
) {
  const safeUri = validateTestDatabaseUri({ uri });
  await mongoose.connect(safeUri, { serverSelectionTimeoutMS: 3000, monitorCommands });
  try {
    const topology = await mongoose.connection.db.admin().command({ hello: 1 });
    validateTestDatabaseTopology(topology, safeUri);
    if (mongoose.connection.name !== ALLOWED_DATABASE) {
      throw new Error('Connected MongoDB database name is not allowlisted.');
    }
    guardedTestUri = safeUri;
  } catch (error) {
    await mongoose.disconnect();
    throw error;
  }
  return mongoose.connection;
}

export async function clearTestDatabase({ preserveIndexes = false } = {}) {
  if (mongoose.connection.readyState !== 1) {
    throw new Error('Refusing cleanup without an active guarded database connection.');
  }
  if (mongoose.connection.name !== ALLOWED_DATABASE)
    throw new Error('Refusing cleanup outside the isolated auth test database.');
  const topology = await mongoose.connection.db.admin().command({ hello: 1 });
  validateTestDatabaseTopology(topology, guardedTestUri);
  if (preserveIndexes) {
    const db = mongoose.connection.db;
    const collections = db.listCollections(
      { type: 'collection', name: { $not: /^system\./u } },
      { nameOnly: true },
    );
    for await (const { name } of collections) await db.collection(name).deleteMany({});
    return;
  }
  await mongoose.connection.dropDatabase();
}

export async function disconnectTestDatabase() {
  guardedTestUri = undefined;
  await mongoose.disconnect();
}
