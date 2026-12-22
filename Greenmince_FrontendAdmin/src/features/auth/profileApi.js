import { baseApi } from '../../state/baseApi.js';

export const profileApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getAdminProfile: builder.query({
      query: () => '/admin/users/me',
      transformResponse: (data) => data.user,
      providesTags: ['Profile'],
    }),
    updateAdminProfile: builder.mutation({
      query: (body) => ({ url: '/admin/users/me', method: 'PATCH', body }),
      invalidatesTags: ['Profile', 'Session'],
    }),
  }),
});

export const { useGetAdminProfileQuery, useUpdateAdminProfileMutation } = profileApi;
