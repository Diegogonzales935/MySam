import { HttpClient } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { catchError, forkJoin, map, Observable, of, switchMap, tap } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from './auth.service';

export type Rol = 'Mesero' | 'Chef' | 'Cajero' | 'Propietario';
export type EstadoOrden =
  | 'Pendiente de pago'
  | 'En espera'
  | 'En preparación'
  | 'Listo para entregar'
  | 'Entregado'
  | 'Cancelada';
export type TipoPedido = 'Mesa' | 'Para llevar';
export type MetodoPago = 'Efectivo' | 'Tarjeta' | 'Yape' | 'Plin';
export type RolBackend = 'ADMINISTRADOR' | 'MESERO' | 'CHEF' | 'CAJERO';

export interface UsuarioAdmin {
  id_usuario: number;
  nombre: string;
  apellido: string;
  usuario: string;
  correo: string | null;
  rol: RolBackend;
  activo: number | boolean;
  fecha_creacion: string;
}

export interface Usuario {
  id: number;
  nombre: string;
  usuario: string;
  rol: Rol;
}

export interface Producto {
  id: number;
  idCategoria: number;
  nombre: string;
  categoria: string;
  precio: number;
}

export interface LineaPedido {
  id: number;
  ordenId: number;
  producto: Producto;
  cantidad: number;
  indicaciones: string;
  pagado: boolean;
}

export interface Orden {
  id: number;
  cuentaId: number;
  tipo: TipoPedido;
  mesa: number | null;
  cliente: string | null;
  lineas: LineaPedido[];
  estado: EstadoOrden;
  mesero: string;
  chef: string | null;
  hora: Date;
}

export interface Cuenta {
  id: number;
  tipo: TipoPedido;
  mesa: number | null;
  ordenId: number | null;
  cliente: string | null;
  mesero: string;
  estado: 'Abierta' | 'Pagada';
  lineas: LineaPedido[];
}

export interface Pago {
  id: number;
  cuentaId: number;
  mesa: number | null;
  mesero: string;
  metodo: MetodoPago;
  monto: number;
  fecha: Date;
  lineas: LineaPedido[];
}

export interface FilaReporte {
  nombre: string;
  cantidad: number;
  monto: number;
}

export interface ReporteVentas {
  desde: string;
  hasta: string;
  total_ventas: number;
  por_metodo: { metodo_pago: string; cantidad_pagos: number; total: number }[];
  por_dia: { fecha: string; cantidad_pagos: number; total: number }[];
  productos_mas_vendidos: { id_producto: number; nombre: string; unidades: number; monto: number }[];
  por_mesero: { mesero: string; cantidad_pagos: number; total: number }[];
  historial_pagos: {
    id_pago: number;
    id_cuenta: number;
    fecha_pago: string;
    metodo_pago: string;
    importe: number;
    numero_mesa: number | null;
    tipo: string;
    mesero: string;
  }[];
}

export interface Resultado {
  ok: boolean;
  mensaje: string;
}

interface ProductoApi {
  id_producto: number;
  id_categoria: number;
  nombre: string;
  categoria: string;
  precio: number;
}

export interface CategoriaApi {
  id_categoria: number;
  nombre: string;
}

interface DetalleApi {
  id_detalle: number;
  id_orden: number;
  id_producto: number;
  producto: string;
  cantidad: number;
  precio_unitario: number;
  subtotal: number;
  indicaciones: string | null;
  id_pago?: number | null;
  nombre_cliente?: string | null;
}

interface OrdenApi {
  id_orden: number;
  id_cuenta: number;
  estado: string;
  tipo: string;
  numero_mesa: number | null;
  mesero_nombre: string;
  mesero_apellido: string;
  nombre_cliente: string | null;
  fecha_registro: string;
  detalles?: DetalleApi[];
}

interface CuentaApi {
  id_cuenta: number;
  tipo: string;
  numero_mesa: number | null;
  estado: string;
  mesero: string;
  productos_pendientes?: DetalleApi[];
}

const ESTADO_UI: Record<string, EstadoOrden> = {
  PENDIENTE_PAGO: 'Pendiente de pago',
  EN_ESPERA: 'En espera',
  EN_PREPARACION: 'En preparación',
  LISTO_PARA_ENTREGAR: 'Listo para entregar',
  ENTREGADO: 'Entregado',
  CANCELADA: 'Cancelada',
};

const ESTADO_API: Record<EstadoOrden, string> = {
  'Pendiente de pago': 'PENDIENTE_PAGO',
  'En espera': 'EN_ESPERA',
  'En preparación': 'EN_PREPARACION',
  'Listo para entregar': 'LISTO_PARA_ENTREGAR',
  Entregado: 'ENTREGADO',
  Cancelada: 'CANCELADA',
};

const METODO_API: Record<MetodoPago, string> = {
  Efectivo: 'EFECTIVO',
  Tarjeta: 'TARJETA',
  Yape: 'YAPE',
  Plin: 'PLIN',
};

@Injectable({ providedIn: 'root' })
export class Data {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly apiUrl = environment.apiUrl.replace(/\/+$/, '');

  readonly productos = signal<Producto[]>([]);
  readonly categorias = signal<CategoriaApi[]>([]);
  readonly mesas = signal<number[]>([]);
  readonly mesasOcupadas = signal<number[]>([]);
  readonly metodosPago: MetodoPago[] = ['Efectivo', 'Tarjeta', 'Yape', 'Plin'];

  readonly usuarioActual = computed<Usuario | null>(() => {
    const usuario = this.auth.usuario();
    if (!usuario) return null;
    const roles: Record<string, Rol> = {
      ADMINISTRADOR: 'Propietario', MESERO: 'Mesero', CHEF: 'Chef', CAJERO: 'Cajero',
    };
    return {
      id: usuario.id_usuario,
      nombre: (usuario.nombre + ' ' + usuario.apellido).trim(),
      usuario: usuario.usuario,
      rol: roles[usuario.rol],
    };
  });

  readonly cuentas = signal<Cuenta[]>([]);
  readonly ordenes = signal<Orden[]>([]);
  readonly pagos = signal<Pago[]>([]);
  readonly usuariosAdmin = signal<UsuarioAdmin[]>([]);
  readonly cuentasAbiertas = computed(() => this.cuentas().filter((c) => c.estado === 'Abierta'));
  readonly reporte = signal<ReporteVentas | null>(null);
  readonly mensajes = signal<{ nombre: string; correo: string; mensaje: string; fecha: Date }[]>([]);

  logout(): void {
    this.auth.cerrarSesion();
  }

  cargarProductos(): Observable<void> {
    return this.http.get<ProductoApi[]>(`${this.apiUrl}/productos`).pipe(
      tap((rows) => this.productos.set(rows.map((row) => this.mapProducto(row)))),
      map(() => undefined),
    );
  }

  cargarCatalogo(): Observable<void> {
    return forkJoin({
      productos: this.http.get<ProductoApi[]>(`${this.apiUrl}/productos`),
      categorias: this.http.get<CategoriaApi[]>(`${this.apiUrl}/categorias`),
    }).pipe(
      tap(({ productos, categorias }) => {
        this.productos.set(productos.map((row) => this.mapProducto(row)));
        this.categorias.set(categorias);
      }),
      map(() => undefined),
    );
  }

  cargarMesas(): Observable<void> {
    return this.http.get<{ numero: number; estado: string }[]>(`${this.apiUrl}/mesas`).pipe(
      tap((rows) => {
        this.mesas.set(rows.map((row) => row.numero));
        this.mesasOcupadas.set(rows.filter((row) => row.estado === 'OCUPADA').map((row) => row.numero));
      }),
      map(() => undefined),
    );
  }

  mesaAbierta(numero: number): boolean {
    return this.mesasOcupadas().includes(numero);
  }

  cargarOrdenes(): Observable<void> {
    return this.http.get<OrdenApi[]>(`${this.apiUrl}/ordenes`).pipe(
      switchMap((rows) => rows.length
        ? forkJoin(rows.map((row) => this.http.get<OrdenApi>(`${this.apiUrl}/ordenes/${row.id_orden}`)))
        : of([] as OrdenApi[])),
      tap((rows) => this.ordenes.set(rows.map((row) => this.mapOrden(row)))),
      map(() => undefined),
    );
  }

  cargarCuentasAbiertas(): Observable<void> {
    return this.http.get<CuentaApi[]>(`${this.apiUrl}/cuentas?estado=ABIERTA`).pipe(
      switchMap((rows) => rows.length
        ? forkJoin(rows.map((row) => this.http.get<CuentaApi>(`${this.apiUrl}/cuentas/${row.id_cuenta}/voucher`)))
        : of([] as CuentaApi[])),
      tap((rows) => this.cuentas.set(rows.map((row) => this.mapCuenta(row)))),
      map(() => undefined),
    );
  }

  cargarCuenta(cuentaId: number): Observable<Cuenta> {
    return this.http.get<CuentaApi>(`${this.apiUrl}/cuentas/${cuentaId}/voucher`).pipe(
      map((row) => this.mapCuenta(row)),
      tap((cuenta) => this.guardarCuenta(cuenta)),
    );
  }

  cargarPagos(cuentaId: number): Observable<void> {
    return this.http.get<any[]>(`${this.apiUrl}/cuentas/${cuentaId}/pagos`).pipe(
      tap((rows) => {
        const cuenta = this.cuentas().find((item) => item.id === cuentaId);
        const pagosCuenta = rows.map((row) => this.mapPago(row, cuenta));
        this.pagos.update((actuales) => [
          ...actuales.filter((pago) => pago.cuentaId !== cuentaId),
          ...pagosCuenta,
        ]);
      }),
      map(() => undefined),
    );
  }

  registrarPedido(
    tipo: TipoPedido,
    mesa: number | null,
    items: { producto: Producto; cantidad: number; indicaciones: string }[],
    nombreCliente = '',
  ): Observable<Resultado> {
    if (tipo === 'Mesa' && !mesa) return of({ ok: false, mensaje: 'Seleccione una mesa.' });
    if (tipo === 'Para llevar' && !nombreCliente.trim()) {
      return of({ ok: false, mensaje: 'Ingrese el nombre del cliente para el pedido para llevar.' });
    }
    if (!items.length) return of({ ok: false, mensaje: 'Agregue al menos un producto.' });

    const body = {
      tipo: tipo === 'Mesa' ? 'MESA' : 'PARA_LLEVAR',
      ...(tipo === 'Mesa' ? { numero_mesa: mesa } : { nombre_cliente: nombreCliente.trim() }),
      items: items.map((item) => ({
        id_producto: item.producto.id,
        cantidad: item.cantidad,
        indicaciones: item.indicaciones.trim(),
      })),
    };

    return this.http.post<{ id_orden: number; estado: string }>(`${this.apiUrl}/pedidos`, body).pipe(
      switchMap((respuesta) => this.conResultadoDeActualizacion(
        forkJoin({
          ordenes: this.cargarOrdenes(),
          mesas: this.cargarMesas(),
          cuentas: this.cargarCuentasAbiertas(),
        }),
        {
          ok: true,
          mensaje: respuesta.estado === 'PENDIENTE_PAGO'
            ? `Pedido para llevar #${respuesta.id_orden} registrado. Debe pagarse antes de enviarlo a cocina.`
            : `Pedido #${respuesta.id_orden} registrado y enviado a cocina.`,
        },
      )),
    );
  }

  cambiarEstado(ordenId: number, nuevo: EstadoOrden): Observable<Resultado> {
    return this.http.patch(`${this.apiUrl}/ordenes/${ordenId}/estado`, { estado: ESTADO_API[nuevo] }).pipe(
      switchMap(() => this.conResultadoDeActualizacion(
        this.cargarOrdenes(),
        { ok: true, mensaje: `Orden #${ordenId} actualizada a «${nuevo}».` },
      )),
    );
  }

  cancelarOrden(ordenId: number): Observable<Resultado> {
    return this.http.delete(`${this.apiUrl}/ordenes/${ordenId}`).pipe(
      switchMap(() => this.conResultadoDeActualizacion(forkJoin({
        ordenes: this.cargarOrdenes(),
        mesas: this.cargarMesas(),
        cuentas: this.cargarCuentasAbiertas(),
      }), { ok: true, mensaje: `Orden #${ordenId} cancelada.` })),
    );
  }

  registrarPago(cuentaId: number, lineaIds: number[], metodo: MetodoPago): Observable<Resultado> {
    if (!lineaIds.length) return of({ ok: false, mensaje: 'Seleccione al menos un producto pendiente.' });
    return this.http.post<{ importe: number; estado_cuenta: string }>(
      `${this.apiUrl}/cuentas/${cuentaId}/pagos`,
      { metodo_pago: METODO_API[metodo], ids_detalle: lineaIds },
    ).pipe(
      switchMap((respuesta) => this.conResultadoDeActualizacion(this.cargarCuentasAbiertas().pipe(
        switchMap(() => this.cargarCuenta(cuentaId)),
        switchMap(() => this.cargarPagos(cuentaId)),
      ), {
          ok: true,
          mensaje: respuesta.estado_cuenta === 'PAGADA'
            ? `Pago de S/ ${Number(respuesta.importe).toFixed(2)} registrado. La cuenta quedó pagada.`
            : `Pago de S/ ${Number(respuesta.importe).toFixed(2)} registrado. Saldo pendiente: S/ ${this.saldo(cuentaId).toFixed(2)}.`,
      })),
    );
  }

  cargarReporte(desde: string, hasta: string): Observable<ReporteVentas> {
    const query = `desde=${encodeURIComponent(desde)}&hasta=${encodeURIComponent(hasta)}`;
    return this.http.get<ReporteVentas>(`${this.apiUrl}/reportes/ventas?${query}`).pipe(
      tap((reporte) => this.reporte.set(reporte)),
    );
  }

  cargarUsuarios(): Observable<void> {
    return this.http.get<UsuarioAdmin[]>(`${this.apiUrl}/usuarios`).pipe(
      tap((usuarios) => this.usuariosAdmin.set(usuarios)),
      map(() => undefined),
    );
  }

  crearUsuario(datos: Omit<UsuarioAdmin, 'id_usuario' | 'activo' | 'fecha_creacion'> & { password: string }): Observable<Resultado> {
    return this.http.post(`${this.apiUrl}/usuarios`, datos).pipe(
      switchMap(() => this.conResultadoDeActualizacion(this.cargarUsuarios(), { ok: true, mensaje: 'Usuario creado.' })),
    );
  }

  actualizarUsuario(id: number, datos: Omit<UsuarioAdmin, 'id_usuario' | 'activo' | 'fecha_creacion'> & { password?: string }): Observable<Resultado> {
    return this.http.put(`${this.apiUrl}/usuarios/${id}`, datos).pipe(
      switchMap(() => this.conResultadoDeActualizacion(this.cargarUsuarios(), { ok: true, mensaje: 'Usuario actualizado.' })),
    );
  }

  cambiarEstadoUsuario(id: number, activo: boolean): Observable<Resultado> {
    return this.http.patch(`${this.apiUrl}/usuarios/${id}`, { activo: activo ? 1 : 0 }).pipe(
      switchMap(() => this.conResultadoDeActualizacion(
        this.cargarUsuarios(),
        { ok: true, mensaje: `Usuario ${activo ? 'activado' : 'desactivado'}.` },
      )),
    );
  }

  agregarProducto(nombre: string, categoria: string, precio: number): Observable<Resultado> {
    if (!nombre.trim() || !categoria.trim() || !(precio > 0)) {
      return of({ ok: false, mensaje: 'Complete nombre, categoría y un precio mayor a 0.' });
    }
    return this.idCategoria(categoria).pipe(
      switchMap((id_categoria) => this.http.post(`${this.apiUrl}/productos`, {
        id_categoria, nombre: nombre.trim(), precio,
      })),
      switchMap(() => this.conResultadoDeActualizacion(this.cargarCatalogo(), { ok: true, mensaje: 'Producto agregado a la carta.' })),
    );
  }

  modificarProducto(id: number, nombre: string, categoria: string, precio: number): Observable<Resultado> {
    if (!nombre.trim() || !categoria.trim() || !(precio > 0)) {
      return of({ ok: false, mensaje: 'Complete nombre, categoría y un precio mayor a 0.' });
    }
    return this.idCategoria(categoria).pipe(
      switchMap((id_categoria) => this.http.put(`${this.apiUrl}/productos/${id}`, {
        id_categoria, nombre: nombre.trim(), precio,
      })),
      switchMap(() => this.conResultadoDeActualizacion(this.cargarCatalogo(), { ok: true, mensaje: 'Producto actualizado en la carta.' })),
    );
  }

  private conResultadoDeActualizacion(
    actualizacion: Observable<unknown>,
    resultado: Resultado,
  ): Observable<Resultado> {
    return actualizacion.pipe(
      map(() => resultado),
      catchError(() => of({
        ...resultado,
        mensaje: `${resultado.mensaje} La operación se guardó, pero no se pudo refrescar la pantalla; vuelve a cargarla.`,
      })),
    );
  }

  saldo(cuentaId: number): number {
    const cuenta = this.cuentas().find((item) => item.id === cuentaId);
    return cuenta ? this.totalLineas(cuenta.lineas) : 0;
  }

  totalLineas(lineas: LineaPedido[]): number {
    return lineas.reduce((total, linea) => total + linea.producto.precio * linea.cantidad, 0);
  }

  registrarMensaje(nombre: string, correo: string, mensaje: string): void {
    this.mensajes.update((mensajes) => [
      ...mensajes,
      { nombre: nombre.trim(), correo: correo.trim(), mensaje: mensaje.trim(), fecha: new Date() },
    ]);
  }

  private idCategoria(nombre: string): Observable<number> {
    const existente = this.categorias().find((categoria) => categoria.nombre.toLowerCase() === nombre.trim().toLowerCase());
    if (existente) return of(existente.id_categoria);
    return this.http.post<{ id_categoria: number }>(`${this.apiUrl}/categorias`, { nombre: nombre.trim() }).pipe(
      tap((resultado) => this.categorias.update((actuales) => [
        ...actuales,
        { id_categoria: resultado.id_categoria, nombre: nombre.trim() },
      ])),
      map((resultado) => resultado.id_categoria),
    );
  }

  private mapProducto(row: ProductoApi): Producto {
    return {
      id: row.id_producto,
      idCategoria: row.id_categoria,
      nombre: row.nombre,
      categoria: row.categoria,
      precio: Number(row.precio),
    };
  }

  private mapDetalle(row: DetalleApi): LineaPedido {
    return {
      id: row.id_detalle,
      ordenId: row.id_orden,
      producto: {
        id: row.id_producto,
        idCategoria: 0,
        nombre: row.producto,
        categoria: '',
        precio: Number(row.precio_unitario),
      },
      cantidad: Number(row.cantidad),
      indicaciones: row.indicaciones ?? '',
      // El endpoint del voucher solo devuelve pendientes y puede omitir id_pago.
      // Tanto null como undefined indican que la línea todavía no está pagada.
      pagado: row.id_pago != null,
    };
  }

  private mapOrden(row: OrdenApi): Orden {
    const estado = ESTADO_UI[row.estado] ?? 'En espera';
    return {
      id: row.id_orden,
      cuentaId: row.id_cuenta,
      tipo: row.tipo === 'PARA_LLEVAR' ? 'Para llevar' : 'Mesa',
      mesa: row.numero_mesa,
      cliente: row.nombre_cliente,
      lineas: (row.detalles ?? []).map((detalle) => this.mapDetalle(detalle)),
      estado,
      mesero: `${row.mesero_nombre} ${row.mesero_apellido}`.trim(),
      chef: null,
      hora: new Date(row.fecha_registro),
    };
  }

  private mapCuenta(row: CuentaApi): Cuenta {
    return {
      id: row.id_cuenta,
      tipo: row.tipo === 'PARA_LLEVAR' ? 'Para llevar' : 'Mesa',
      mesa: row.numero_mesa,
      ordenId: row.productos_pendientes?.[0]?.id_orden ?? null,
      cliente: row.productos_pendientes?.[0]?.nombre_cliente ?? null,
      mesero: row.mesero,
      estado: row.estado === 'PAGADA' ? 'Pagada' : 'Abierta',
      lineas: (row.productos_pendientes ?? []).map((detalle) => this.mapDetalle(detalle)),
    };
  }

  private mapPago(row: any, cuenta?: Cuenta): Pago {
    const metodo = Object.entries(METODO_API).find(([, api]) => api === row.metodo_pago)?.[0] as MetodoPago | undefined;
    return {
      id: row.id_pago,
      cuentaId: row.id_cuenta,
      mesa: cuenta?.mesa ?? null,
      mesero: cuenta?.mesero ?? '',
      metodo: metodo ?? 'Efectivo',
      monto: Number(row.importe),
      fecha: new Date(row.fecha_pago),
      lineas: (row.productos ?? []).map((detalle: DetalleApi) => this.mapDetalle(detalle)),
    };
  }

  private guardarCuenta(cuenta: Cuenta): void {
    this.cuentas.update((cuentas) => {
      const index = cuentas.findIndex((actual) => actual.id === cuenta.id);
      if (index < 0) return [...cuentas, cuenta];
      return cuentas.map((actual) => actual.id === cuenta.id ? cuenta : actual);
    });
  }
}
