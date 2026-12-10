import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, exhaustMap, timer } from 'rxjs';
import { Data, FilaReporte, Pago } from '../../core/services/data';

function aFecha(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

@Component({
  imports: [FormsModule, CurrencyPipe, DatePipe],
  selector: 'app-reportes',
  styleUrl: './reportes.css',
  templateUrl: './reportes.html',
})
export class Reportes implements OnInit {
  private readonly data = inject(Data);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly desde = signal(aFecha(new Date(Date.now() - 30 * 86400000)));
  protected readonly hasta = signal(aFecha(new Date()));
  protected readonly cargando = signal(false);
  protected readonly error = signal('');

  ngOnInit(): void {
    this.consultar();
    timer(30_000, 30_000).pipe(
      exhaustMap(() => this.data.cargarReporte(this.desde(), this.hasta()).pipe(
        catchError((error) => {
          this.error.set(error.error?.mensaje ?? 'No se pudo actualizar el reporte de ventas.');
          return EMPTY;
        }),
      )),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  protected consultar(): void {
    this.cargando.set(true);
    this.error.set('');
    this.data.cargarReporte(this.desde(), this.hasta()).subscribe({
      next: () => this.cargando.set(false),
      error: (error) => {
        this.cargando.set(false);
        this.error.set(error.error?.mensaje ?? 'No se pudo cargar el reporte de ventas.');
      },
    });
  }

  protected readonly pagos = computed<Pago[]>(() => (this.data.reporte()?.historial_pagos ?? []).map((p) => ({
    id: p.id_pago,
    cuentaId: p.id_cuenta,
    mesa: p.numero_mesa,
    mesero: p.mesero,
    metodo: ({ EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', YAPE: 'Yape', PLIN: 'Plin' } as Record<string, Pago['metodo']>)[p.metodo_pago] ?? 'Efectivo',
    monto: Number(p.importe),
    fecha: new Date(p.fecha_pago),
    lineas: [],
  })));

  protected readonly total = computed(() => Number(this.data.reporte()?.total_ventas ?? 0));
  protected readonly porMetodo = computed<FilaReporte[]>(() => (this.data.reporte()?.por_metodo ?? []).map((f) => ({
    nombre: ({ EFECTIVO: 'Efectivo', TARJETA: 'Tarjeta', YAPE: 'Yape', PLIN: 'Plin' } as Record<string, string>)[f.metodo_pago] ?? f.metodo_pago,
    cantidad: Number(f.cantidad_pagos),
    monto: Number(f.total),
  })));
  protected readonly porMesero = computed<FilaReporte[]>(() => (this.data.reporte()?.por_mesero ?? []).map((f) => ({
    nombre: f.mesero,
    cantidad: Number(f.cantidad_pagos),
    monto: Number(f.total),
  })));
  protected readonly productos = computed<FilaReporte[]>(() => (this.data.reporte()?.productos_mas_vendidos ?? []).map((f) => ({
    nombre: f.nombre,
    cantidad: Number(f.unidades),
    monto: Number(f.monto),
  })));

  porcentaje(monto: number): number {
    return this.total() ? Math.round((monto / this.total()) * 100) : 0;
  }
}
