import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import ProductCard from '../../../src/components/product/ProductCard.jsx';
import { formatPaiseAsInr } from '../../../src/utils/currency.js';

const product = {
  id: 'produce-1',
  name: 'Fresh produce',
  shortDescription: 'A returned catalog description',
  catalogAvailability: 'available',
  dietaryClassification: 'vegetarian',
  images: [],
  variants: [
    {
      id: 'small',
      name: 'Small pack',
      quantity: { amount: '250', unit: 'g' },
      pricePaise: 4500,
      catalogAvailability: 'available',
    },
    {
      id: 'large',
      name: 'Large pack',
      quantity: { amount: '1', unit: 'kg' },
      pricePaise: 12000,
      catalogAvailability: 'temporarily_unavailable',
    },
  ],
};

describe('ProductCard', () => {
  it('changes displayed price and unavailable state for the selected returned variant', async () => {
    const user = userEvent.setup();
    render(<ProductCard product={product} />);

    await user.selectOptions(screen.getByRole('combobox'), 'large');
    expect(screen.getByText(formatPaiseAsInr(12000))).toBeInTheDocument();
    expect(screen.getByText('Temporarily unavailable')).toBeInTheDocument();
    expect(screen.getByText(/1 kg/)).toBeInTheDocument();
  });

  it('reconciles a selected variant when refreshed product data no longer contains it', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ProductCard product={product} />);
    await user.selectOptions(screen.getByRole('combobox'), 'large');

    rerender(<ProductCard product={{ ...product, variants: [product.variants[0]] }} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText(formatPaiseAsInr(4500))).toBeInTheDocument();
    expect(screen.getByText('Small pack · 250 g')).toBeInTheDocument();
  });

  it('preserves a backend-provided zero price and handles a missing variant list', () => {
    const freeItem = {
      ...product,
      variants: [{ ...product.variants[0], pricePaise: 0 }],
    };
    const { rerender } = render(<ProductCard product={freeItem} />);
    expect(screen.getByText(formatPaiseAsInr(0))).toBeInTheDocument();

    rerender(<ProductCard product={{ ...product, variants: [] }} />);
    expect(screen.getByText('Price unavailable')).toBeInTheDocument();
    expect(screen.getByText('No selectable variant is currently listed.')).toBeInTheDocument();
  });
});
