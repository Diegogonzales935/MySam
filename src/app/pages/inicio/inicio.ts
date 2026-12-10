import { Component, computed, DestroyRef, inject, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, exhaustMap, forkJoin, of, timer } from 'rxjs';
import { Data } from '../../core/services/data';

@Component({
  imports: [RouterLink],
  selector: 'app-inicio',
  styleUrl: './inicio.css',
  templateUrl: './inicio.html',
})
export class Inicio implements OnInit {
  private readonly data = inject(Data);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly usuario = this.data.usuarioActual;

  ngOnInit(): void {
    const rol = this.usuario()?.rol;
    const cargarOrdenes = rol !== 'Cajero' ? this.data.cargarOrdenes() : of(undefined);
    const cargarCuentas = ['Mesero', 'Cajero', 'Propietario'].includes(rol ?? '')
      ? this.data.cargarCuentasAbiertas()
      : of(undefined);

    timer(0, 15_000).pipe(
      exhaustMap(() => forkJoin({ ordenes: cargarOrdenes, cuentas: cargarCuentas }).pipe(
        catchError((error) => {
          console.error('No se pudo actualizar el resumen', error);
          return EMPTY;
        }),
      )),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  protected readonly resumen = computed(() => {
    const os = this.data.ordenes();
    return {
      espera: os.filter((o) => o.estado === 'En espera').length,
      preparacion: os.filter((o) => o.estado === 'En preparación').length,
      listas: os.filter((o) => o.estado === 'Listo para entregar').length,
      cuentas: this.data.cuentasAbiertas().length,
    };
  });

  protected readonly accesos = computed(() => {
    const rol = this.usuario()?.rol;
    const todos = [
      { ruta: '/mesero/registro-pedido', titulo: 'Registrar pedido', desc: 'Toma pedidos de mesa o para llevar.', icono: 'bi-journal-plus', roles: ['Mesero'] },
      { ruta: '/mesero/mis-pedidos', titulo: 'Mis pedidos', desc: 'Revisa el estado y confirma entregas.', icono: 'bi-list-check', roles: ['Mesero'] },
      { ruta: '/cocina', titulo: 'Cocina', desc: 'Comandas en orden de llegada.', icono: 'bi-fire', roles: ['Chef'] },
      { ruta: '/caja', titulo: 'Caja', desc: 'Cobros, pagos parciales y vouchers.', icono: 'bi-cash-coin', roles: ['Cajero'] },
      { ruta: '/reportes', titulo: 'Reportes', desc: 'Ventas por fecha, producto, método y mesero.', icono: 'bi-bar-chart', roles: ['Propietario'] },
      { ruta: '/carta', titulo: 'Carta', desc: 'Administra los productos de la carta.', icono: 'bi-book', roles: ['Propietario'] },
      { ruta: '/admin/usuarios', titulo: 'Usuarios y roles', desc: 'Administra los accesos del personal.', icono: 'bi-people', roles: ['Propietario'] },
    ];
    return rol ? todos.filter((a) => a.roles.includes(rol)) : [];
  });
}
