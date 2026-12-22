export function Notice({ children, tone = 'error' }) {
  return children ? (
    <div className={`notice notice-${tone}`} role="status">
      {children}
    </div>
  ) : null;
}
