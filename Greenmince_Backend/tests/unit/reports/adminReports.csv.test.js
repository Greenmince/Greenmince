import { describe, expect, it, vi } from 'vitest';
import { createAdminReportsController } from '../../../src/controllers/reports/adminReports.controller.js';
import { adminReportExportQuerySchemas } from '../../../src/validations/reports/adminReports.validation.js';

describe('administrator report CSV exports', () => {
  it('uses the customer calculation once and emits safe rectangular UTF-8 CSV with private attachment headers', async () => {
    const service = {
      customers: vi.fn().mockResolvedValue({
        filters: { from: '2026-12-01', to: '2026-12-02' },
        asOf: '2026-12-03T00:00:00.000Z',
        dateBasis: 'User.createdAt; Order.acceptedAt',
        purchasing: {
          acceptedPurchaseCount: 0,
          averageAdjustedCommercialOrderValuePaise: null,
          note: '  =HYPERLINK("https://unsafe")',
          tabAttempt: '\t=1+1',
          unicodeText: 'Crème, "greens"\nfresh',
          negativeNumericPaise: -25,
        },
      }),
    };
    const controller = createAdminReportsController({
      service,
      schemas: { exports: adminReportExportQuerySchemas },
    });
    const response = {
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      send: vi.fn(),
    };
    const next = vi.fn();
    await controller.exportCsv(
      { params: { reportType: 'customers' }, query: { from: '2026-12-01', to: '2026-12-02' } },
      response,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(service.customers).toHaveBeenCalledOnce();
    expect(response.set).toHaveBeenCalledWith(
      expect.objectContaining({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition':
          'attachment; filename="greenmince-customers-2026-12-01-2026-12-02.csv"',
        'Cache-Control': 'private, no-store',
      }),
    );
    const csv = response.send.mock.calls[0][0].toString('utf8');
    expect(
      csv.startsWith(
        'reportType,periodFrom,periodTo,dateBasis,dimension,metric,value,unit,knowledge,asOf\r\n',
      ),
    ).toBe(true);
    expect(csv).toContain("'  =HYPERLINK(");
    expect(csv).toContain("'\t=1+1");
    expect(csv).toContain('Crème, ""greens""\nfresh');
    expect(csv).toContain(',-25,integer paise');
    expect(csv).toContain('integer paise');
    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
  });

  it('rejects pagination-specific CSV filters and unsupported report types', async () => {
    const service = { products: vi.fn() };
    const controller = createAdminReportsController({
      service,
      schemas: { exports: adminReportExportQuerySchemas },
    });
    const next = vi.fn();
    await controller.exportCsv(
      {
        params: { reportType: 'products' },
        query: { from: '2026-12-01', to: '2026-12-02', cursor: 'abc' },
      },
      {},
      next,
    );
    expect(next).toHaveBeenCalledOnce();
    expect(service.products).not.toHaveBeenCalled();
    const unsupported = vi.fn();
    await controller.exportCsv({ params: { reportType: 'xlsx' }, query: {} }, {}, unsupported);
    expect(unsupported).toHaveBeenCalledOnce();
    const inheritedName = vi.fn();
    await controller.exportCsv(
      { params: { reportType: 'constructor' }, query: {} },
      {},
      inheritedName,
    );
    expect(inheritedName).toHaveBeenCalledOnce();
  });

  it('exports all product groups through a single shared report calculation', async () => {
    const service = {
      products: vi.fn().mockResolvedValue({
        filters: {},
        asOf: '2026-12-03T00:00:00.000Z',
        dateBasis: 'delivery date',
        groups: [
          {
            periodFrom: '2026-12-01',
            periodTo: '2026-12-01',
            productId: 'a'.repeat(24),
            variantId: 'variant-1',
            productLabel: 'Café greens',
            sourceQuantities: { daily: 3 },
            commercialAttribution: { adjustedAttributedPaise: null, state: 'unavailable' },
          },
        ],
      }),
    };
    const controller = createAdminReportsController({
      service,
      schemas: { exports: adminReportExportQuerySchemas },
    });
    const response = {
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      send: vi.fn(),
    };
    await controller.exportCsv(
      { params: { reportType: 'products' }, query: { from: '2026-12-01', to: '2026-12-01' } },
      response,
      vi.fn(),
    );
    expect(service.products).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-12-01' }), {
      allRows: true,
    });
    expect(response.send.mock.calls[0][0].toString('utf8')).toContain('Café greens');
  });

  it('rejects row and UTF-8 byte overflow before setting successful response headers', async () => {
    const schemas = { exports: adminReportExportQuerySchemas };
    const productService = {
      products: vi.fn().mockResolvedValue({
        filters: {},
        asOf: '2026-12-03T00:00:00.000Z',
        dateBasis: 'delivery date',
        groups: Array.from({ length: 2_000 }, (_, index) => ({
          periodFrom: '2026-12-01',
          periodTo: '2026-12-01',
          productId: index.toString().padStart(24, '0'),
          variantId: `variant-${index}`,
          originalAcceptedQuantity: 1,
          remainingObligationQuantity: 1,
          deliveredQuantity: 0,
        })),
      }),
    };
    const productController = createAdminReportsController({ service: productService, schemas });
    const productResponse = {
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      send: vi.fn(),
    };
    await expect(
      productController.exportCsv(
        { params: { reportType: 'products' }, query: { from: '2026-12-01', to: '2026-12-01' } },
        productResponse,
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: 'REPORT_EXPORT_LIMIT' });
    expect(productResponse.set).not.toHaveBeenCalled();

    const customerService = {
      customers: vi.fn().mockResolvedValue({
        filters: { from: '2026-12-01', to: '2026-12-01' },
        asOf: '2026-12-03T00:00:00.000Z',
        note: 'x'.repeat(5 * 1024 * 1024),
      }),
    };
    const customerController = createAdminReportsController({ service: customerService, schemas });
    const customerResponse = {
      status: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      send: vi.fn(),
    };
    await expect(
      customerController.exportCsv(
        { params: { reportType: 'customers' }, query: { from: '2026-12-01', to: '2026-12-01' } },
        customerResponse,
        vi.fn(),
      ),
    ).rejects.toMatchObject({ code: 'REPORT_EXPORT_LIMIT' });
    expect(customerResponse.set).not.toHaveBeenCalled();
  });
});
