import React from 'react';

/**
 * Shows a spinner while loading and the error (with "Try again") if loading failed;
 * otherwise renders its children. Never shows empty data as if it were real.
 */
const LoadGate = ({ loading, error, onRetry, children }) => {
  if (loading) {
    return (
      <div className="loading-spinner" role="status">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto" />
          <p className="mt-3 text-sm text-gray-500">Loading…</p>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="alert-error flex items-center justify-between gap-3" role="alert">
        <span>{error}</span>
        {onRetry && <button type="button" className="btn-secondary" onClick={onRetry}>Try again</button>}
      </div>
    );
  }
  return children;
};

export default LoadGate;
