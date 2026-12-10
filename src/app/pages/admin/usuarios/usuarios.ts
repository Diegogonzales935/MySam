import { Component, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, exhaustMap, timer } from 'rxjs';
import { Data, RolBackend, UsuarioAdmin } from '../../../core/services/data';

@Component({
  imports: [FormsModule],
  selector: 'app-usuarios-admin',
  templateUrl: './usuarios.html',
})
export class UsuariosAdmin implements OnInit {
  protected readonly data = inject(Data);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly mensaje = signal<{ ok: boolean; texto: string } | null>(null);
  protected readonly cargando = signal(false);
  protected readonly roles: RolBackend[] = ['ADMINISTRADOR', 'MESERO', 'CHEF', 'CAJERO'];

  idSeleccionado: number | null = null;
  nombre = '';
  apellido = '';
  usuario = '';
  correo = '';
  password = '';
  rol: RolBackend = 'MESERO';

  ngOnInit(): void {
    timer(0, 30_000).pipe(
      exhaustMap(() => this.data.cargarUsuarios().pipe(
        catchError((error) => {
          this.mostrarError(error);
          return EMPTY;
        }),
      )),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  cargar(): void {
    this.cargando.set(true);
    this.data.cargarUsuarios().subscribe({
      next: () => this.cargando.set(false),
      error: (error) => {
        this.cargando.set(false);
        this.mostrarError(error);
      },
    });
  }

  seleccionar(user: UsuarioAdmin): void {
    this.idSeleccionado = user.id_usuario;
    this.nombre = user.nombre;
    this.apellido = user.apellido;
    this.usuario = user.usuario;
    this.correo = user.correo ?? '';
    this.rol = user.rol;
    this.password = '';
    this.mensaje.set(null);
  }

  guardar(): void {
    if (this.cargando()) return;
    this.cargando.set(true);
    this.mensaje.set(null);
    const datos = {
      nombre: this.nombre.trim(),
      apellido: this.apellido.trim(),
      usuario: this.usuario.trim(),
      correo: this.correo.trim() || null,
      rol: this.rol,
    };
    const solicitud = this.idSeleccionado === null
      ? this.data.crearUsuario({ ...datos, password: this.password })
      : this.data.actualizarUsuario(
          this.idSeleccionado,
          { ...datos, ...(this.password ? { password: this.password } : {}) },
        );

    solicitud.subscribe({
      next: (resultado) => {
        this.cargando.set(false);
        this.mensaje.set({ ok: resultado.ok, texto: resultado.mensaje });
        if (resultado.ok) this.limpiar();
      },
      error: (error) => {
        this.cargando.set(false);
        this.mostrarError(error);
      },
    });
  }

  cambiarEstado(user: UsuarioAdmin): void {
    if (user.id_usuario === this.data.usuarioActual()?.id) {
      this.mensaje.set({ ok: false, texto: 'No puedes desactivar tu propio usuario.' });
      return;
    }
    const activar = !Boolean(user.activo);
    const accion = activar ? 'activar' : 'desactivar';
    if (!window.confirm(`¿Deseas ${accion} a ${user.nombre} ${user.apellido}?`)) return;
    this.data.cambiarEstadoUsuario(user.id_usuario, activar).subscribe({
      next: (resultado) => this.mensaje.set({ ok: resultado.ok, texto: resultado.mensaje }),
      error: (error) => this.mostrarError(error),
    });
  }

  limpiar(): void {
    this.idSeleccionado = null;
    this.nombre = '';
    this.apellido = '';
    this.usuario = '';
    this.correo = '';
    this.password = '';
    this.rol = 'MESERO';
  }

  private mostrarError(error: any): void {
    this.mensaje.set({ ok: false, texto: error.error?.mensaje ?? 'No se pudo conectar con la API.' });
  }
}
