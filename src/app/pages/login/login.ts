import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { finalize, switchMap } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';

@Component({
  imports: [FormsModule, RouterLink],
  selector: 'app-login',
  styleUrl: './login.css',
  templateUrl: './login.html',
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  usuario = '';
  clave = '';
  protected readonly error = signal('');
  protected readonly cargando = signal(false);

  ingresar(): void {
    this.error.set('');
    if (!this.usuario.trim() || !this.clave) {
      this.error.set('Ingrese su usuario y contraseña.');
      return;
    }

    this.cargando.set(true);
    this.auth
      .login({ usuario: this.usuario.trim(), clave: this.clave })
      .pipe(
        switchMap(() => this.auth.obtenerPerfil()),
        finalize(() => this.cargando.set(false)),
      )
      .subscribe({
        next: () => {
          const destino = this.route.snapshot.queryParamMap.get('returnUrl');
          const rutaInterna = destino?.startsWith('/') && !destino.startsWith('//') ? destino : '/inicio';
          void this.router.navigateByUrl(rutaInterna);
        },
        error: (respuesta) => {
          this.auth.cerrarSesion();
          this.error.set(
            respuesta.error?.mensaje ??
              (respuesta.status === 0
                ? 'No se pudo conectar con la API. Verifique la URL y CORS.'
                : 'Usuario o contraseña incorrectos.'),
          );
        },
      });
  }
}
