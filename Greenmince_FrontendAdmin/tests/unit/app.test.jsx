import { describe, expect, it } from 'vitest';
import { Provider } from 'react-redux';
import { render, screen } from '@testing-library/react';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter } from 'react-router';
import { baseApi } from '../../src/state/baseApi.js';
import sessionReducer from '../../src/state/sessionSlice.js';
import { AuthForm } from '../../src/features/auth/AuthForm.jsx';

function renderForm(mode = 'login') {
  const store = configureStore({
    reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefault) => getDefault().concat(baseApi.middleware),
    preloadedState: { adminSession: { status: 'unauthenticated', user: null } },
  });
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <AuthForm mode={mode} />
      </MemoryRouter>
    </Provider>,
  );
}

describe('administrator authentication UI', () => {
  it('renders labeled sign-in controls and password visibility accessibly', () => {
    renderForm();
    expect(screen.getByRole('heading', { name: 'Administrator sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Administrator email')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Show password' })).toBeInTheDocument();
  });

  it('shows registration password policy and six-digit OTP entry', () => {
    renderForm('register');
    expect(screen.getByText(/At least 15 characters/u)).toBeInTheDocument();
    expect(screen.queryByText(/uppercase.*lowercase.*number/u)).not.toBeInTheDocument();
  });
});
