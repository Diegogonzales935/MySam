import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, exhaustMap, timer } from 'rxjs';
import { Data, EstadoOrden } from '../../core/services/data';
import { COLOR_ESTADO } from '../mesero/mis-pedidos/mis-pedidos';

@Component({
  imports: [DatePipe],
  selector: 'app-cocina',
  styleUrl: './cocina.css',
  templateUrl: './cocina.html',
})
export class Cocina implements OnInit {
  private readonly data = inject(Data);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly color = COLOR_ESTADO;
  protected readonly mensaje = signal<{ ok: boolean; texto: string } | null>(null);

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

  // HU02: órdenes pendientes ordenadas por hora de registro (orden de llegada)
  protected readonly pendientes = computed(() =>
    this.data
      .ordenes()
      .filter((o) => o.estado === 'En espera' || o.estado === 'En preparación')
      .sort((a, b) => a.hora.getTime() - b.hora.getTime()),
  );

  protected readonly listas = computed(() =>
    this.data.ordenes().filter((o) => o.estado === 'Listo para entregar'),
  );

  // HU03: actualización de estado respetando la secuencia
  cambiar(id: number, estado: EstadoOrden): void {
    this.data.cambiarEstado(id, estado).subscribe({
      next: (r) => this.mensaje.set({ ok: r.ok, texto: r.mensaje }),
      error: (error) => this.mostrarError(error),
    });
  }

  private mostrarError(error: any): void {
    this.mensaje.set({ ok: false, texto: error.error?.mensaje ?? 'No se pudo conectar con la API.' });
  }
}
