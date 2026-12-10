export type RolUsuario = 'ADMINISTRADOR' | 'MESERO' | 'CHEF' | 'CAJERO';

export interface LoginRequest {
  usuario: string;
  clave: string;
}

export interface UsuarioBackend {
  id_usuario: number;
  nombre: string;
  apellido: string;
  usuario: string;
  correo: string | null;
  rol: RolUsuario;
  activo: boolean | number;
}

export interface LoginResponse {
  token: string;
  tipo: 'Bearer';
  expira_en_minutos: number;
  usuario: UsuarioBackend;
}
