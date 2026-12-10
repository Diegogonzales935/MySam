import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { RolUsuario } from '../models/auth.models';

const rolInterfaz: Record<RolUsuario, string> = {
  ADMINISTRADOR: 'Propietario',
  MESERO: 'Mesero',
  CHEF: 'Chef',
  CAJERO: 'Cajero',
};

export const authGuard: CanActivateFn = (route, state) => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (!authService.autenticado()) {
    return router.createUrlTree(['/login'], {
      queryParams: { returnUrl: state.url },
    });
  }

  const roles = route.data?.['roles'] as string[] | undefined;
  const rol = authService.rol();
  if (roles && rol && !roles.includes(rolInterfaz[rol])) {
    return router.parseUrl('/inicio');
  }

  return true;
};
