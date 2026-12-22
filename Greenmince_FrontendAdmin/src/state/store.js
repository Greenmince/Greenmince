import { configureStore } from '@reduxjs/toolkit';
import { baseApi } from './baseApi.js';
import sessionReducer from './sessionSlice.js';

export const store = configureStore({
  reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
  middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
});
