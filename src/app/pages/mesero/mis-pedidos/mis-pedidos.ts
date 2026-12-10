import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, exhaustMap, timer } from 'rxjs';
import { Data, EstadoOrden } from '../../../core/services/data';

export const COLOR_ESTADO: Record<EstadoOrden, string> = {
  'Pendiente de pago': 'bg-warning text-dark',
  'En espera': 'bg-warning text-dark',
  'En preparación': 'bg-primary',
  'Listo para entregar': 'bg-success',
  Entregado: 'bg-secondary',
  Cancelada: 'bg-dark',
};

@Component({
  imports: [DatePipe],
  selector: 'app-mis-pedidos',
  styleUrl: './mis-pedidos.css',
  templateUrl: './mis-pedidos.html',
})
export class MisPedidos implements OnInit {
  private readonly data = inject(Data);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly mensaje = signal<{ ok: boolean; texto: string } | null>(null);
  protected readonly color = COLOR_ESTADO;

  ngOnInit(): void {
    timer(0, 15_000).pipe(
      exhaustMap(() => this.data.cargarOrdenes().pipe(
        catchError((error) => {
          this.mostrarError(error);
          return EMPTY;
        }),
      )),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  /** El mesero ve sus pedidos; el propietario ve todos. */
  protected readonly ordenes = computed(() => {
    const u = this.data.usuarioActual();
    const os = this.data.ordenes();
    const propias = u?.rol === 'Propietario'
      ? os
      : os.filter((o) => o.mesero === u?.nombre && o.estado !== 'Entregado');
    return [...propias].sort((a, b) => b.hora.getTime() - a.hora.getTime());
  });

  // HU04: confirmar entrega (solo si está «Listo para entregar»)
  confirmarEntrega(id: number): void {
    this.data.cambiarEstado(id, 'Entregado').subscribe({
      next: (r) => this.mensaje.set({ ok: r.ok, texto: r.mensaje }),
      error: (error) => this.mostrarError(error),
    });
  }

  cancelar(id: number): void {
    if (!window.confirm(`¿Cancelar la orden #${id}? Esta acción no se puede deshacer.`)) return;
    this.data.cancelarOrden(id).subscribe({
      next: (r) => this.mensaje.set({ ok: r.ok, texto: r.mensaje }),
      error: (error) => this.mostrarError(error),
    });
  }

  private mostrarError(error: any): void {
    this.mensaje.set({ ok: false, texto: error.error?.mensaje ?? 'No se pudo conectar con la API.' });
  }
}
