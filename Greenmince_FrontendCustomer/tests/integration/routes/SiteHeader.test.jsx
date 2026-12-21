import { Provider } from 'react-redux';
import { MemoryRouter, useLocation } from 'react-router';
import { render, screen, within } from '@testing-library/react';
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

describe('hero media fallback', () => {
  it('keeps an accessible food-image fallback when approved standalone photography is unavailable', () => {
    render(<HeroSection />);

    expect(
      screen.getByRole('img', { name: 'Food photography is not available yet' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Food imagery is not available here yet.')).toBeInTheDocument();
  });
});
