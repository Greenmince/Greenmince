import { AppError } from '../../utils/AppError.js';
import { sendSuccess } from '../../utils/successResponse.js';

const MAX_EXPORT_ROWS = 5_000;
const MAX_EXPORT_BYTES = 5 * 1024 * 1024;
const CSV_COLUMNS = [
  'reportType',
  'periodFrom',
  'periodTo',
  'dateBasis',
  'dimension',
  'metric',
  'value',
  'unit',
  'knowledge',
  'asOf',
];

function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  let text = String(value);
  if (/^[\s\u0000-\u001f\u007f-\u009f\ufeff]*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text))
    text = `'${text}`;
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function scalarRows(reportType, report) {
  const rows = [];
  const excluded = new Set([
    'filters',
    'asOf',
    'pagination',
    'resourceLimits',
    'consistency',
    'labelRule',
    'categoryKnowledge',
    'accountingNotice',
  ]);
  function visit(value, meta, path) {
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      rows.push({
        ...meta,
        metric: path,
        value,
        unit: /Paise$/u.test(path)
          ? 'integer paise'
          : /Quantit(?:y|ies)/u.test(path)
            ? 'source quantity'
            : /repeatCustomerRate|completionRate/u.test(path)
              ? 'ratio rounded to 6 decimal places'
              : /averagePurchaseFrequency/u.test(path)
                ? 'accepted purchases per active customer'
                : '',
        knowledge: value === null ? 'unknown' : '',
      });
      if (rows.length > MAX_EXPORT_ROWS)
        throw new AppError('CSV export row limit exceeded.', 503, 'REPORT_EXPORT_LIMIT');
      return;
    }
    if (Array.isArray(value) || !value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (excluded.has(key) || child === undefined) continue;
      if (key === 'groups' && Array.isArray(child)) {
        for (const group of child) {
          const groupMeta = {
            ...meta,
            periodFrom: group.periodFrom ?? group.from ?? group.periodKey ?? '',
            periodTo: group.periodTo ?? group.to ?? group.periodKey ?? '',
          };
          const dimensions = ['slot', 'productId', 'variantId', 'productLabel', 'variantLabel']
            .filter((name) => group[name] !== undefined)
            .map((name) => `${name}=${group[name]}`)
            .join('|');
          for (const [groupKey, groupValue] of Object.entries(group))
            if (
              ![
                'periodFrom',
                'periodTo',
                'periodKey',
                'from',
                'to',
                'slot',
                'productId',
                'variantId',
                'productLabel',
                'variantLabel',
                'historicalProductNames',
                'historicalVariantNames',
              ].includes(groupKey)
            )
              visit(
                groupValue,
                {
                  ...groupMeta,
                  dimension: dimensions,
                  dateBasis:
                    groupKey === 'acceptedCommercial'
                      ? 'Order.acceptedAt'
                      : groupKey === 'verifiedCaptures'
                        ? 'authoritative payment capture timestamp'
                        : groupKey === 'financialAdjustments'
                          ? 'FinancialAdjustment.occurredAt'
                          : groupKey === 'pendingRefundObligations'
                            ? 'RefundObligation.createdAt'
                            : groupMeta.dateBasis,
                },
                groupKey,
              );
        }
      } else if (!Array.isArray(child)) {
        const sectionBasis =
          key === 'fulfillments'
            ? 'Fulfillment.deliveryDate (scheduled IST business date)'
            : ['purchases', 'commercial', 'payments'].includes(key)
              ? 'Order.createdAt (IST purchase cohort; associated financial events are not re-dated)'
              : meta.dateBasis;
        visit(child, { ...meta, dateBasis: sectionBasis }, path ? `${path}.${key}` : key);
      }
    }
  }
  const dateBasis = report.dateBasis ?? report.stateBasis ?? report.completionRateSemantics ?? '';
  visit(
    Object.fromEntries(Object.entries(report).filter(([key]) => !excluded.has(key))),
    { reportType, dateBasis, asOf: report.asOf },
    '',
  );
  return rows;
}

function encodeCsv(rows, reportType) {
  const lines = [CSV_COLUMNS.join(',')];
  let bytes = Buffer.byteLength(`${lines[0]}\r\n`, 'utf8');
  for (const row of rows) {
    const line = CSV_COLUMNS.map((column) =>
      csvCell(column === 'reportType' ? reportType : row[column]),
    ).join(',');
    const encodedBytes = Buffer.byteLength(`${line}\r\n`, 'utf8');
    if (bytes + encodedBytes > MAX_EXPORT_BYTES)
      throw new AppError('CSV export byte limit exceeded.', 503, 'REPORT_EXPORT_LIMIT');
    bytes += encodedBytes;
    lines.push(line);
  }
  return Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8');
}

function parse(schema, value, next) {
  const result = schema.safeParse(value);
  if (!result.success) {
    next(new AppError('Invalid reporting query.', 400, 'VALIDATION_ERROR'));
    return null;
  }
  return result.data;
}

export function createAdminReportsController({ service, schemas }) {
  return {
    dashboard: async (req, res, next) => {
      const query = parse(schemas.dashboard, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Administrator dashboard retrieved',
        data: await service.dashboard(query),
      });
    },
    sales: async (req, res, next) => {
      const query = parse(schemas.sales, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Sales report retrieved',
        data: await service.sales(query),
      });
    },
    products: async (req, res, next) => {
      const query = parse(schemas.products, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Product report retrieved',
        data: await service.products(query),
      });
    },
    customers: async (req, res, next) => {
      const query = parse(schemas.customers, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Customer report retrieved',
        data: await service.customers(query),
      });
    },
    deliveries: async (req, res, next) => {
      const query = parse(schemas.deliveries, req.query, next);
      if (!query) return;
      return sendSuccess(res, {
        message: 'Delivery report retrieved',
        data: await service.deliveries(query),
      });
    },
    exportCsv: async (req, res, next) => {
      const reportType = req.params.reportType;
      const schema = Object.hasOwn(schemas.exports, reportType)
        ? schemas.exports[reportType]
        : null;
      if (!schema)
        return next(new AppError('Unsupported report export type.', 400, 'INVALID_REPORT_TYPE'));
      const query = parse(schema, req.query, next);
      if (!query) return;
      const report =
        reportType === 'products'
          ? await service.products(query, { allRows: true })
          : reportType === 'deliveries'
            ? await service.deliveries({ ...query, limit: 100 }, { allRows: true })
            : await service[reportType](query);
      const rows = scalarRows(reportType, report);
      const csv = encodeCsv(rows, reportType);
      const from = report.filters?.from ?? 'current';
      const to = report.filters?.to ?? from;
      res
        .status(200)
        .set({
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="greenmince-${reportType}-${from}-${to}.csv"`,
          'Cache-Control': 'private, no-store',
          Pragma: 'no-cache',
        })
        .send(csv);
    },
  };
}
