import { HttpClient } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom, Observable, tap } from 'rxjs';
import { environment } from '../../../environments/environment';
import { LoginRequest, LoginResponse, UsuarioBackend } from '../models/auth.models';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = environment.apiUrl.replace(/\/+$/, '');

  private readonly usuarioSignal = signal<UsuarioBackend | null>(null);
  private readonly autenticadoSignal = signal(false);

  readonly usuario = this.usuarioSignal.asReadonly();
  readonly autenticado = this.autenticadoSignal.asReadonly();
  readonly rol = computed(() => this.usuarioSignal()?.rol ?? null);

  login(datos: LoginRequest): Observable<LoginResponse> {
    this.cerrarSesion();
    return this.http.post<LoginResponse>(this.apiUrl + '/auth/login', datos).pipe(
      tap((respuesta) => {
        localStorage.setItem('token', respuesta.token);
      }),
    );
  }

  obtenerPerfil(): Observable<UsuarioBackend> {
    return this.http.get<UsuarioBackend>(this.apiUrl + '/auth/me').pipe(
      tap((usuario) => {
        this.usuarioSignal.set(usuario);
        this.autenticadoSignal.set(true);
      }),
    );
  }

  async inicializarSesion(): Promise<void> {
    const token = localStorage.getItem('token');
    if (!token) {
      this.cerrarSesion();
      return;
    }

    try {
      await firstValueFrom(this.obtenerPerfil());
    } catch {
      this.cerrarSesion();
    }
  }

  cerrarSesion(): void {
    localStorage.removeItem('token');
    this.usuarioSignal.set(null);
    this.autenticadoSignal.set(false);
  }
}
