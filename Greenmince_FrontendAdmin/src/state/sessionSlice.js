import { createSlice } from '@reduxjs/toolkit';

const sessionSlice = createSlice({
  name: 'adminSession',
  initialState: { status: 'unknown', user: null },
  reducers: {
    sessionAuthenticated(state, action) {
      state.status = 'authenticated';
      state.user = action.payload;
    },
    sessionUnauthenticated(state) {
      state.status = 'unauthenticated';
      state.user = null;
    },
  },
});

export const { sessionAuthenticated, sessionUnauthenticated } = sessionSlice.actions;
export default sessionSlice.reducer;
