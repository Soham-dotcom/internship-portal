import React from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { getAuthRole, homePathFor } from '../auth/session';

/**
 * Shows the nested routes only to the listed roles; anyone else goes to their own
 * home page. A convenience for the UI only: the server refuses these pages' data
 * to the wrong roles anyway (the default-deny gate).
 */
const RoleRoute = ({ allow }) => {
  const role = getAuthRole();
  return allow.includes(role) ? <Outlet /> : <Navigate to={homePathFor(role)} replace />;
};

export default RoleRoute;
