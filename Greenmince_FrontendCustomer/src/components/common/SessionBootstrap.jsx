import { useInitializeSessionQuery } from '../../redux/api/baseApi.js';

export default function SessionBootstrap({ children }) {
  useInitializeSessionQuery();
  return children;
}
