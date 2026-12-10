import { Component, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { CurrencyPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, EMPTY, exhaustMap, timer } from 'rxjs';
import { Data, Producto } from '../../core/services/data';

@Component({
  imports: [FormsModule, CurrencyPipe],
  selector: 'app-carta',
  styleUrl: './carta.css',
  templateUrl: './carta.html',
})
export class Carta implements OnInit {
  protected readonly data = inject(Data);
  private readonly destroyRef = inject(DestroyRef);

  nombre = '';
  categoria = '';
  precio: number | null = null;
  protected readonly mensaje = signal<{ ok: boolean; texto: string } | null>(null);

  ngOnInit(): void {
    timer(0, 30_000).pipe(
      exhaustMap(() => this.data.cargarCatalogo().pipe(
        catchError((error) => {
          this.mostrarError(error);
          return EMPTY;
        }),
      )),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe();
  }

  agregar(): void {
    this.data.agregarProducto(this.nombre, this.categoria, Number(this.precio)).subscribe({
      next: (r) => {
        this.mensaje.set({ ok: r.ok, texto: r.mensaje });
        if (r.ok) this.limpiarFormulario();
      },
      error: (error) => this.mostrarError(error),
    });
  }

  idSeleccionado: number | null = null;

  seleccionarProducto(producto: Producto): void {
    this.idSeleccionado = producto.id;
    this.nombre = producto.nombre;
    this.categoria = producto.categoria;
    this.precio = producto.precio;
  }


  modificar(): void {
    if (this.idSeleccionado === null) return;

    this.data.modificarProducto(this.idSeleccionado, this.nombre, this.categoria, Number(this.precio)).subscribe({
      next: (r) => {
        this.mensaje.set({ ok: r.ok, texto: r.mensaje });
        if (r.ok) this.limpiarFormulario();
      },
      error: (error) => this.mostrarError(error),
    });
  }

  private limpiarFormulario(): void {
    this.idSeleccionado = null;
    this.nombre = '';
    this.categoria = '';
    this.precio = null;
  }

  private mostrarError(error: any): void {
    this.mensaje.set({ ok: false, texto: error.error?.mensaje ?? 'No se pudo conectar con la API.' });
  }
}
