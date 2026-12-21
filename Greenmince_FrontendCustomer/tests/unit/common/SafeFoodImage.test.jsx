import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import SafeFoodImage from '../../../src/components/common/SafeFoodImage.jsx';
import { apiBaseUrl } from '../../../src/config/env.js';

describe('safe food image presentation', () => {
  it('renders a safe local API image and replaces it with a labelled fallback after failure', () => {
    render(
      <SafeFoodImage
        image={{ url: `${apiBaseUrl}/media/catalog-item.webp` }}
        alt="Catalogue item"
      />,
    );

    const image = screen.getByRole('img', { name: 'Catalogue item' });
    expect(image).toHaveAttribute('src', `${apiBaseUrl}/media/catalog-item.webp`);
    fireEvent.error(image);
    expect(screen.getByRole('img', { name: 'Food image unavailable' })).toBeInTheDocument();
  });

  it('prefers a valid backend image, falls back to local media on failure, then shows the accessible fallback', () => {
    const { container } = render(
      <SafeFoodImage
        image={{ url: `${apiBaseUrl}/media/category.webp` }}
        localImage="/assets/approved-category.webp"
        alt=""
      />,
    );

    const image = container.querySelector('img');
    expect(image).toHaveAttribute('src', `${apiBaseUrl}/media/category.webp`);
    expect(image).toHaveAttribute('alt', '');

    fireEvent.error(image);
    expect(container.querySelector('img')).toHaveAttribute('src', '/assets/approved-category.webp');
    fireEvent.error(container.querySelector('img'));
    expect(screen.getByRole('img', { name: 'Food image unavailable' })).toBeInTheDocument();
  });
});
