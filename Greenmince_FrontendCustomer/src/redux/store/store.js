import { configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';
import { baseApi } from '../api/baseApi.js';
import sessionReducer from '../slices/sessionSlice.js';

export const store = configureStore({
  reducer: { [baseApi.reducerPath]: baseApi.reducer, session: sessionReducer },
  middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
});

setupListeners(store.dispatch);
