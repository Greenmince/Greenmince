import { createSlice } from '@reduxjs/toolkit';

const initialState = { status: 'unknown', user: null };
const sessionSlice = createSlice({
  name: 'session',
  initialState,
  reducers: {
    sessionAuthenticated: (state, action) => {
      state.status = 'authenticated';
      state.user = action.payload;
    },
    sessionUnauthenticated: (state) => {
      state.status = 'unauthenticated';
      state.user = null;
    },
    sessionUnknown: () => initialState,
  },
});
export const { sessionAuthenticated, sessionUnauthenticated, sessionUnknown } =
  sessionSlice.actions;
export default sessionSlice.reducer;
