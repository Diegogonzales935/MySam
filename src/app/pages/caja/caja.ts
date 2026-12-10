import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, exhaustMap, finalize, Observable, of, switchMap, tap, timer } from 'rxjs';
import { Data, MetodoPago, Pago } from '../../core/services/data';

@Component({
  imports: [FormsModule, CurrencyPipe, DatePipe],
  selector: 'app-caja',
  styleUrl: './caja.css',
  templateUrl: './caja.html',
})
export class Caja implements OnInit {
  protected readonly data = inject(Data);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly busqueda = signal('');
  protected readonly cuentaId = signal<number | null>(null);
  protected readonly seleccion = signal<number[]>([]);
  protected readonly metodo = signal<MetodoPago>('Efectivo');
  protected readonly mensaje = signal<{ ok: boolean; texto: string } | null>(null);
  protected readonly ultimoPago = signal<Pago | null>(null);
  protected readonly registrandoPago = signal(false);

  ngOnInit(): void {
    timer(0, 15_000).pipe(
      exhaustMap(() => {
        if (this.registrandoPago()) return EMPTY;
        return this.actualizarCuentas().pipe(
          catchError((error) => {
            this.mostrarError(error);
            return EMPTY;
          }),
        );
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  // HU05: buscar cuentas por número de mesa
  protected readonly cuentas = computed(() => {
    const q = this.busqueda().trim();
    return this.data
      .cuentasAbiertas()
      .filter((c) => c.lineas.some((linea) => !linea.pagado))
      .filter((c) => !q || (c.tipo === 'Mesa' ? String(c.mesa) === q : 'llevar'.includes(q.toLowerCase())));
  });

  protected readonly cuenta = computed(() => {
    const cuenta = this.data.cuentas().find((c) => c.id === this.cuentaId());
    if (!cuenta) return null;
    // Las cuentas abiertas sin saldo (por ejemplo, con todas sus órdenes canceladas)
    // se conservan para nuevos pedidos, pero ya no deben mostrarse en Caja.
    if (cuenta.estado === 'Abierta' && !cuenta.lineas.some((linea) => !linea.pagado)) return null;
    return cuenta;
  });
  protected readonly pendientes = computed(() => this.cuenta()?.lineas.filter((l) => !l.pagado) ?? []);
  protected readonly saldo = computed(() => this.data.totalLineas(this.pendientes()));
  protected readonly importe = computed(() =>
    this.data.totalLineas(this.pendientes().filter((l) => this.seleccion().includes(l.id))),
  );

  abrir(id: number): void {
    this.cuentaId.set(id);
    this.seleccion.set([]);
    this.mensaje.set(null);
    this.ultimoPago.set(null);
    this.data.cargarCuenta(id).subscribe({
      error: (error) => this.mostrarError(error),
    });
    this.data.cargarPagos(id).subscribe({
      error: (error) => this.mostrarError(error),
    });
  }

  alternar(id: number, marcado: boolean): void {
    this.seleccion.update((s) => (marcado ? [...s, id] : s.filter((x) => x !== id)));
  }

  seleccionarTodo(): void {
    this.seleccion.set(this.pendientes().map((l) => l.id));
  }

  pagar(): void {
    const id = this.cuentaId();
    if (id === null || this.registrandoPago()) return;
    this.registrandoPago.set(true);
    this.data.registrarPago(id, this.seleccion(), this.metodo()).pipe(
      finalize(() => this.registrandoPago.set(false)),
    ).subscribe({
      next: (r) => {
        this.mensaje.set({ ok: r.ok, texto: r.mensaje });
        if (r.ok) {
          const pagosCuenta = this.data.pagos().filter((p) => p.cuentaId === id);
          this.ultimoPago.set(pagosCuenta.at(-1) ?? null);
          this.seleccion.set([]);
        }
      },
      error: (error) => this.mostrarError(error),
    });
  }

  imprimir(): void {
    window.print();
  }

  private mostrarError(error: any): void {
    this.mensaje.set({ ok: false, texto: error.error?.mensaje ?? 'No se pudo conectar con la API.' });
  }

  private actualizarCuentas(): Observable<unknown> {
    const cuentaSeleccionada = this.cuentaId();
    return this.data.cargarCuentasAbiertas().pipe(
      switchMap(() => cuentaSeleccionada === null
        ? of(null)
        : this.data.cargarCuenta(cuentaSeleccionada).pipe(
            switchMap(() => this.data.cargarPagos(cuentaSeleccionada)),
          )),
      tap(() => {
        if (cuentaSeleccionada === null) return;
        const cuenta = this.data.cuentas().find((item) => item.id === cuentaSeleccionada);
        const pendientes = new Set(cuenta?.lineas.filter((linea) => !linea.pagado).map((linea) => linea.id) ?? []);
        this.seleccion.update((ids) => ids.filter((id) => pendientes.has(id)));
        const pagos = this.data.pagos().filter((pago) => pago.cuentaId === cuentaSeleccionada);
        this.ultimoPago.set(pagos.at(-1) ?? null);
      }),
    );
  }
}
