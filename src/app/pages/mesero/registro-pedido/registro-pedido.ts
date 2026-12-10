import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { CurrencyPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, exhaustMap, forkJoin, timer } from 'rxjs';
import { Data, Producto, TipoPedido } from '../../../core/services/data';

interface ItemCarrito {
  producto: Producto;
  cantidad: number;
  indicaciones: string;
}

@Component({
  imports: [FormsModule, CurrencyPipe],
  selector: 'app-registro-pedido',
  styleUrl: './registro-pedido.css',
  templateUrl: './registro-pedido.html',
})
export class RegistroPedido implements OnInit {
  protected readonly data = inject(Data);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly tipo = signal<TipoPedido>('Mesa');
  protected readonly mesa = signal<number | null>(null);
  protected readonly categoria = signal('Todas');
  protected readonly carrito = signal<ItemCarrito[]>([]);
  protected readonly mensaje = signal<{ ok: boolean; texto: string } | null>(null);
  protected readonly enviando = signal(false);
  nombreCliente = '';

  ngOnInit(): void {
    timer(0, 30_000).pipe(
      exhaustMap(() => forkJoin({
        catalogo: this.data.cargarCatalogo(),
        mesas: this.data.cargarMesas(),
      }).pipe(
        catchError((error) => {
          this.mostrarError(error);
          return EMPTY;
        }),
      )),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  protected readonly categorias = computed(() => [
    'Todas',
    ...new Set(this.data.productos().map((p) => p.categoria)),
  ]);

  protected readonly productosFiltrados = computed(() =>
    this.categoria() === 'Todas'
      ? this.data.productos()
      : this.data.productos().filter((p) => p.categoria === this.categoria()),
  );

  protected readonly total = computed(() =>
    this.carrito().reduce((s, i) => s + i.producto.precio * (i.cantidad || 0), 0),
  );

  /** Mesas con cuenta abierta (para agregar nuevas solicitudes). */
  mesaAbierta(n: number): boolean {
    return this.data.mesaAbierta(n);
  }

  cambiarTipo(t: TipoPedido): void {
    this.tipo.set(t);
    if (t === 'Para llevar') this.mesa.set(null);
  }

  agregar(p: Producto): void {
    this.mensaje.set(null);
    this.carrito.update((c) => {
      const existe = c.find((i) => i.producto.id === p.id);
      return existe
        ? c.map((i) => (i.producto.id === p.id ? { ...i, cantidad: i.cantidad + 1 } : i))
        : [...c, { producto: p, cantidad: 1, indicaciones: '' }];
    });
  }

  quitar(i: ItemCarrito): void {
    this.carrito.update((c) => c.filter((x) => x !== i));
  }

  actualizar(i: ItemCarrito, cambios: Partial<ItemCarrito>): void {
    this.carrito.update((c) => c.map((x) => (x === i ? { ...x, ...cambios } : x)));
  }

  confirmar(): void {
    if (this.enviando()) return;
    this.enviando.set(true);
    this.mensaje.set(null);
    this.data.registrarPedido(this.tipo(), this.mesa(), this.carrito(), this.nombreCliente).subscribe({
      next: (resultado) => {
        this.enviando.set(false);
        this.mensaje.set({ ok: resultado.ok, texto: resultado.mensaje });
        if (resultado.ok) {
          this.carrito.set([]);
          this.mesa.set(null);
          this.nombreCliente = '';
        }
      },
      error: (error) => {
        this.enviando.set(false);
        this.mostrarError(error);
      },
    });
  }

  private mostrarError(error: any): void {
    this.mensaje.set({
      ok: false,
      texto: error.error?.mensaje ?? 'No se pudo conectar con la API. Intente nuevamente.',
    });
  }
}
