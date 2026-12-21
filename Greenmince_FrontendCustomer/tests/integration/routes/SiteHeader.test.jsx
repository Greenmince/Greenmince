import { Provider } from 'react-redux';
import { MemoryRouter, useLocation } from 'react-router';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import SiteHeader from '../../../src/components/layout/SiteHeader.jsx';
import HeroSection from '../../../src/components/home/HeroSection.jsx';
import { store } from '../../../src/redux/store/store.js';

function CurrentPath() {
  const location = useLocation();
  return <output aria-label="Current location">{location.pathname + location.hash}</output>;
}

function renderHeader() {
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <SiteHeader />
        <CurrentPath />
      </MemoryRouter>
    </Provider>,
  );
}

describe('responsive customer header navigation', () => {
  it('shows the asymmetric menu button and opens an accessible navigation panel', async () => {
    const user = userEvent.setup();
    renderHeader();

    expect(screen.getByRole('img', { name: 'Greenmince' }).getAttribute('src')).toMatch(
      /greenmince-logo-optimized\.webp$/,
    );

    const trigger = screen.getByRole('button', { name: 'Open navigation menu' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveClass('menu-toggle');
    expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).not.toBeInTheDocument();

    await user.click(trigger);
    expect(screen.getByRole('button', { name: 'Close navigation menu' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByRole('navigation', { name: 'Mobile navigation' })).toBeInTheDocument();
    const mobileNavigation = screen.getByRole('navigation', { name: 'Mobile navigation' });
    expect(within(mobileNavigation).getByRole('link', { name: /Daily meals/ })).toHaveAttribute(
      'href',
      '/#daily-meals',
    );
  });

  it('closes on Escape and restores focus to the menu button', async () => {
    const user = userEvent.setup();
    renderHeader();

    const trigger = screen.getByRole('button', { name: 'Open navigation menu' });
    await user.click(trigger);
    await user.keyboard('{Escape}');

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).not.toBeInTheDocument();
  });

  it('closes after following a destination and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    renderHeader();

    const trigger = screen.getByRole('button', { name: 'Open navigation menu' });
    await user.click(trigger);
    const mobileNavigation = screen.getByRole('navigation', { name: 'Mobile navigation' });
    await user.click(within(mobileNavigation).getByRole('link', { name: /Weekly packages/ }));

    expect(screen.getByLabelText('Current location')).toHaveTextContent('/#weekly-packages');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });
});

describe('homepage hero photography', () => {
  it('renders the local hero photo eagerly with reserved dimensions and useful alternative text', () => {
    const { container } = render(<HeroSection />);

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('Freshness for your everyday table.');
    expect(heading).toHaveClass('hero-reveal-heading');
    const primaryAction = screen.getByRole('link', { name: /Explore available food/ });
    expect(primaryAction).toHaveAttribute('href', '#shop-categories');
    expect(primaryAction.parentElement).toHaveClass('hero-reveal-actions');
    expect(screen.getByRole('link', { name: /See daily meals/ })).toHaveAttribute(
      'href',
      '#daily-meals',
    );
    const image = screen.getByRole('img', { name: 'A basket filled with fresh vegetables' });
    expect(image).toHaveAttribute('width', '1600');
    expect(image).toHaveAttribute('height', '1200');
    expect(image).toHaveAttribute('loading', 'eager');
    expect(image).toHaveAttribute('fetchpriority', 'high');
    expect(image.getAttribute('src')).toMatch(/hero-fresh-food-photo\.webp$/);
    expect(image.parentElement).toHaveClass('aspect-[4/3]');
    expect(image.parentElement).not.toHaveClass('bg-sage', 'border', 'rounded-[18px]');
    const decorations = container.querySelectorAll('.hero-floating-asset');
    expect(decorations).toHaveLength(3);
    decorations.forEach((decoration) => {
      expect(decoration).toHaveAttribute('aria-hidden', 'true');
      expect(decoration).toHaveAttribute('alt', '');
    });
  });

  it('shows an accessible fallback if the local image cannot load', () => {
    render(<HeroSection />);

    fireEvent.error(screen.getByRole('img', { name: 'A basket filled with fresh vegetables' }));

    expect(
      screen.getByRole('img', { name: 'Greenmince fresh food image unavailable' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Food image unavailable')).toBeInTheDocument();
  });
});
