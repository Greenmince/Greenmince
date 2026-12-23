import mongoose from 'mongoose';
import { loadEnvironment } from '../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import {
  createCatalogIndexMaintenance,
  parseCatalogIndexArguments,
} from '../src/modules/catalog/catalogIndexMaintenance.js';

let exitCode = 0;
try {
  const options = parseCatalogIndexArguments(process.argv.slice(2));
  const configuration = loadEnvironment();
  if (configuration.NODE_ENV === 'production') {
    throw new Error('Catalog index maintenance is disabled in production execution contexts.');
  }
  mongoose.set('autoIndex', false);
  await connectDatabase(configuration);
  if (mongoose.connection.name !== options.database) {
    throw new Error(
      `Connected database does not match the explicitly selected database (${options.database}).`,
    );
  }
  const maintenance = createCatalogIndexMaintenance({ database: mongoose.connection.db });
  const report = options.create ? await maintenance.create() : await maintenance.inspect();
  console.log(
    JSON.stringify(
      {
        database: options.database,
        mode: options.create ? 'create-and-verify' : 'inspect',
        indexes: report,
      },
      null,
      2,
    ),
  );
  if (!options.create && report.some((item) => item.missing.length || item.incompatible.length))
    exitCode = 2;
} catch (error) {
  const safeMessage = String(error.message ?? 'Catalog index maintenance failed.').replace(
    /mongodb(?:\+srv)?:\/\/\S+/giu,
    '[database URI redacted]',
  );
  console.error(
    JSON.stringify({
      code: error.code ?? 'CATALOG_INDEX_MAINTENANCE_FAILED',
      message: safeMessage,
      conflicts: error.conflicts,
      failures: error.failures,
    }),
  );
  exitCode = 1;
} finally {
  if (mongoose.connection.readyState !== 0) {
    try {
      await disconnectDatabase();
    } catch {
      exitCode = 1;
    }
  }
}
process.exitCode = exitCode;
