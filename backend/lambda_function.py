"""
AWS Lambda para Chifa MY SAM.

Runtime: Python 3.12
Integración esperada: API Gateway HTTP API, payload format 2.0
Base de datos: MySQL 8 / Amazon RDS o Aurora
Handler de Lambda: lambda_function.lambda_handler

El archivo usa los nombres de tablas y columnas de
database/mysql/chifa_mysam.sql. Los paquetes pymysql, bcrypt y PyJWT
se cargan desde la capa de Lambda.
"""

import base64
import json
import logging
import os
import re
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal

import bcrypt
import jwt
import pymysql


logger = logging.getLogger()
logger.setLevel(logging.INFO)

JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
JWT_EXPIRES_MINUTES = int(os.getenv("JWT_EXPIRES_MINUTES", "60"))
DB_PORT = int(os.getenv("DB_PORT", "3306"))
DB_CONNECT_TIMEOUT = int(os.getenv("DB_CONNECT_TIMEOUT", "5"))
CORS_ORIGIN = os.getenv("CORS_ORIGIN", "*")

ROLES = {"ADMINISTRADOR", "MESERO", "CHEF", "CAJERO"}
ORDER_STATES = {
    "PENDIENTE_PAGO",
    "EN_ESPERA",
    "EN_PREPARACION",
    "LISTO_PARA_ENTREGAR",
    "ENTREGADO",
    "CANCELADA",
}
PAYMENT_METHODS = {"EFECTIVO", "TARJETA", "YAPE", "PLIN"}
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def json_default(value):
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return float(value)
    return str(value)


def response(status, body=None):
    return {
        "statusCode": status,
        "headers": {
            "content-type": "application/json; charset=utf-8",
            "access-control-allow-origin": CORS_ORIGIN,
            "access-control-allow-headers": "authorization,content-type",
            "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
        },
        "body": "" if body is None else json.dumps(
            body, ensure_ascii=False, default=json_default
        ),
    }


def get_connection():
    required = ("DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD")
    missing = [name for name in required if not os.getenv(name)]
    if missing:
        raise RuntimeError("Faltan variables de Lambda: " + ", ".join(missing))

    ssl_config = None
    if os.getenv("DB_SSL", "true").lower() == "true":
        ssl_config = {"check_hostname": True}
        ca_file = os.getenv("DB_SSL_CA")
        if ca_file:
            ssl_config["ca"] = ca_file

    return pymysql.connect(
        host=os.environ["DB_HOST"],
        port=DB_PORT,
        user=os.environ["DB_USER"],
        password=os.environ["DB_PASSWORD"],
        database=os.environ["DB_NAME"],
        charset="utf8mb4",
        cursorclass=pymysql.cursors.DictCursor,
        connect_timeout=DB_CONNECT_TIMEOUT,
        autocommit=False,
        ssl=ssl_config,
    )


def parse_event(event):
    request_context = event.get("requestContext") or {}
    http_context = request_context.get("http") or {}
    method = (http_context.get("method") or event.get("httpMethod") or "GET").upper()
    path = (event.get("rawPath") or event.get("path") or "/").rstrip("/") or "/"
    body = event.get("body") or "{}"

    try:
        if event.get("isBase64Encoded"):
            body = base64.b64decode(body).decode("utf-8")
        data = json.loads(body) if isinstance(body, str) else (body or {})
    except (ValueError, UnicodeDecodeError):
        raise ApiError(400, "El cuerpo de la solicitud no contiene JSON válido.")

    if not isinstance(data, dict):
        raise ApiError(400, "El cuerpo debe ser un objeto JSON.")

    headers = {
        str(key).lower(): value
        for key, value in (event.get("headers") or {}).items()
    }
    query = event.get("queryStringParameters") or {}
    return method, path, data, query, headers


def require_fields(data, fields):
    missing = [field for field in fields if data.get(field) is None or data.get(field) == ""]
    if missing:
        raise ApiError(400, "Campos obligatorios: " + ", ".join(missing))


def require_roles(user, *roles):
    if user["rol"] not in roles:
        raise ApiError(403, "No tienes permisos para realizar esta operación.")


def as_int(value, field, minimum=None):
    if isinstance(value, bool):
        raise ApiError(400, f"{field} debe ser un número entero.")
    try:
        result = int(value)
    except (TypeError, ValueError):
        raise ApiError(400, f"{field} debe ser un número entero.")
    if minimum is not None and result < minimum:
        raise ApiError(400, f"{field} debe ser como mínimo {minimum}.")
    return result


def validate_email(value, optional=False):
    if optional and (value is None or value == ""):
        return None
    if not isinstance(value, str) or not EMAIL_RE.match(value.strip()):
        raise ApiError(400, "El correo electrónico no tiene un formato válido.")
    return value.strip().lower()


def hash_password(value):
    if not isinstance(value, str) or not value:
        raise ApiError(400, "La contraseña es obligatoria.")
    if len(value.encode("utf-8")) > 72:
        raise ApiError(400, "La contraseña no puede superar 72 bytes para bcrypt.")
    return bcrypt.hashpw(value.encode("utf-8"), bcrypt.gensalt(rounds=12)).decode("utf-8")


def get_user_from_token(conn, headers):
    authorization = headers.get("authorization", "")
    if not authorization.startswith("Bearer "):
        raise ApiError(401, "Se requiere un token Bearer.")
    token = authorization[7:].strip()
    secret = os.getenv("JWT_SECRET")
    if not secret:
        raise RuntimeError("Falta la variable JWT_SECRET en Lambda.")
    try:
        claims = jwt.decode(token, secret, algorithms=[JWT_ALGORITHM])
        user_id = as_int(claims.get("sub"), "sub", minimum=1)
    except (jwt.InvalidTokenError, ApiError, TypeError):
        raise ApiError(401, "Token inválido o expirado.")

    with conn.cursor() as cur:
        cur.execute(
            """SELECT id_usuario,nombre,apellido,usuario,correo,rol,activo
               FROM usuarios WHERE id_usuario=%s""",
            (user_id,),
        )
        user = cur.fetchone()
    if not user or not user["activo"]:
        raise ApiError(401, "Usuario inexistente o desactivado.")
    return user


def login(conn, data):
    identity = data.get("usuario") or data.get("correo")
    password = data.get("clave") or data.get("password")
    require_fields({"usuario": identity, "clave": password}, ["usuario", "clave"])

    if not isinstance(identity, str) or not isinstance(password, str):
        raise ApiError(400, "Usuario y contraseña deben ser texto.")
    identity = identity.strip()

    with conn.cursor() as cur:
        if "@" in identity:
            cur.execute(
                """SELECT id_usuario,nombre,apellido,usuario,correo,password_hash,rol,activo
                   FROM usuarios WHERE correo=%s""",
                (identity.lower(),),
            )
        else:
            cur.execute(
                """SELECT id_usuario,nombre,apellido,usuario,correo,password_hash,rol,activo
                   FROM usuarios WHERE usuario=%s""",
                (identity,),
            )
        user = cur.fetchone()

    if not user or not user["activo"]:
        raise ApiError(401, "Usuario o contraseña incorrectos.")
    try:
        valid = bcrypt.checkpw(password.encode("utf-8"), user["password_hash"].encode("utf-8"))
    except (ValueError, TypeError):
        valid = False
    if not valid:
        raise ApiError(401, "Usuario o contraseña incorrectos.")

    secret = os.getenv("JWT_SECRET")
    if not secret:
        raise RuntimeError("Falta la variable JWT_SECRET en Lambda.")
    now = datetime.now(timezone.utc)
    token = jwt.encode(
        {
            "sub": str(user["id_usuario"]),
            "rol": user["rol"],
            "iat": now,
            "exp": now + timedelta(minutes=JWT_EXPIRES_MINUTES),
        },
        secret,
        algorithm=JWT_ALGORITHM,
    )
    return {
        "token": token,
        "tipo": "Bearer",
        "expira_en_minutos": JWT_EXPIRES_MINUTES,
        "usuario": {
            "id_usuario": user["id_usuario"],
            "nombre": user["nombre"],
            "apellido": user["apellido"],
            "usuario": user["usuario"],
            "correo": user["correo"],
            "rol": user["rol"],
            "activo": user["activo"],
        },
    }


def user_routes(conn, method, path, data, query, user):
    require_roles(user, "ADMINISTRADOR")
    with conn.cursor() as cur:
        if path == "/usuarios" and method == "GET":
            sql = """SELECT id_usuario,nombre,apellido,usuario,correo,rol,activo,
                            fecha_creacion,fecha_actualizacion
                     FROM usuarios WHERE 1=1"""
            params = []
            search = (query.get("buscar") or "").strip()
            if search:
                pattern = "%" + search + "%"
                sql += " AND (nombre LIKE %s OR apellido LIKE %s OR usuario LIKE %s OR correo LIKE %s)"
                params.extend([pattern, pattern, pattern, pattern])
            role = query.get("rol")
            if role:
                if role not in ROLES:
                    raise ApiError(400, "Rol inválido.")
                sql += " AND rol=%s"
                params.append(role)
            if query.get("activo") in ("0", "1"):
                sql += " AND activo=%s"
                params.append(int(query["activo"]))
            sql += " ORDER BY nombre,apellido"
            cur.execute(sql, params)
            return 200, cur.fetchall()

        if path == "/usuarios" and method == "POST":
            require_fields(data, ["nombre", "apellido", "usuario", "password", "rol"])
            role = data["rol"]
            if role not in ROLES:
                raise ApiError(400, "Rol inválido.")
            email = validate_email(data.get("correo"), optional=True)
            cur.execute(
                """INSERT INTO usuarios
                   (nombre,apellido,usuario,correo,password_hash,rol,activo)
                   VALUES(%s,%s,%s,%s,%s,%s,1)""",
                (
                    data["nombre"].strip(),
                    data["apellido"].strip(),
                    data["usuario"].strip(),
                    email,
                    hash_password(data["password"]),
                    role,
                ),
            )
            user_id = cur.lastrowid
            cur.execute(
                """SELECT id_usuario,nombre,apellido,usuario,correo,rol,activo,
                          fecha_creacion,fecha_actualizacion
                   FROM usuarios WHERE id_usuario=%s""",
                (user_id,),
            )
            return 201, cur.fetchone()

        match = re.fullmatch(r"/usuarios/(\d+)", path)
        if match:
            user_id = int(match.group(1))
            if method == "GET":
                cur.execute(
                    """SELECT id_usuario,nombre,apellido,usuario,correo,rol,activo,
                              fecha_creacion,fecha_actualizacion
                       FROM usuarios WHERE id_usuario=%s""",
                    (user_id,),
                )
                result = cur.fetchone()
                if not result:
                    raise ApiError(404, "Usuario no encontrado.")
                return 200, result

            if method == "PUT":
                require_fields(data, ["nombre", "apellido", "usuario", "rol"])
                if data["rol"] not in ROLES:
                    raise ApiError(400, "Rol inválido.")
                email = validate_email(data.get("correo"), optional=True)
                cur.execute(
                    """UPDATE usuarios SET nombre=%s,apellido=%s,usuario=%s,correo=%s,rol=%s
                       WHERE id_usuario=%s""",
                    (
                        data["nombre"].strip(),
                        data["apellido"].strip(),
                        data["usuario"].strip(),
                        email,
                        data["rol"],
                        user_id,
                    ),
                )
                if data.get("password"):
                    cur.execute(
                        "UPDATE usuarios SET password_hash=%s WHERE id_usuario=%s",
                        (hash_password(data["password"]), user_id),
                    )
                cur.execute(
                    """SELECT id_usuario,nombre,apellido,usuario,correo,rol,activo,
                              fecha_creacion,fecha_actualizacion
                       FROM usuarios WHERE id_usuario=%s""",
                    (user_id,),
                )
                result = cur.fetchone()
                if not result:
                    raise ApiError(404, "Usuario no encontrado.")
                return 200, result

            if method == "PATCH":
                active = data.get("activo")
                if active not in (0, 1, False, True):
                    raise ApiError(400, "Debe enviar activo: 1 o 0.")
                if user_id == user["id_usuario"] and int(active) == 0:
                    raise ApiError(400, "No puedes desactivar tu propio usuario.")
                cur.execute(
                    "UPDATE usuarios SET activo=%s WHERE id_usuario=%s",
                    (int(active), user_id),
                )
                if cur.rowcount == 0:
                    cur.execute("SELECT id_usuario FROM usuarios WHERE id_usuario=%s", (user_id,))
                    if not cur.fetchone():
                        raise ApiError(404, "Usuario no encontrado.")
                return 200, {"mensaje": "Estado del usuario actualizado."}

    raise ApiError(404, "Ruta de usuarios no encontrada.")


def catalog_routes(conn, method, path, data, query, user):
    with conn.cursor() as cur:
        if path == "/categorias" and method == "GET":
            cur.execute(
                "SELECT id_categoria,nombre,descripcion,activo FROM categorias WHERE activo=1 ORDER BY nombre"
            )
            return 200, cur.fetchall()

        if path == "/categorias" and method == "POST":
            require_roles(user, "ADMINISTRADOR")
            require_fields(data, ["nombre"])
            cur.execute(
                "INSERT INTO categorias(nombre,descripcion,activo) VALUES(%s,%s,1)",
                (data["nombre"].strip(), data.get("descripcion")),
            )
            return 201, {"id_categoria": cur.lastrowid, "mensaje": "Categoría creada."}

        category_match = re.fullmatch(r"/categorias/(\d+)", path)
        if category_match and method == "PATCH":
            require_roles(user, "ADMINISTRADOR")
            active = data.get("activo")
            if active not in (0, 1, False, True):
                raise ApiError(400, "Debe enviar activo: 1 o 0.")
            cur.execute(
                "UPDATE categorias SET activo=%s WHERE id_categoria=%s",
                (int(active), int(category_match.group(1))),
            )
            if cur.rowcount == 0:
                cur.execute(
                    "SELECT id_categoria FROM categorias WHERE id_categoria=%s",
                    (int(category_match.group(1)),),
                )
                if not cur.fetchone():
                    raise ApiError(404, "Categoría no encontrada.")
            return 200, {"mensaje": "Categoría actualizada."}

        if path == "/productos" and method == "GET":
            sql = """SELECT p.id_producto,p.id_categoria,c.nombre AS categoria,
                            p.nombre,p.descripcion,p.precio,p.activo
                     FROM productos p JOIN categorias c ON c.id_categoria=p.id_categoria
                     WHERE p.activo=1 AND c.activo=1"""
            params = []
            if query.get("id_categoria"):
                sql += " AND p.id_categoria=%s"
                params.append(as_int(query["id_categoria"], "id_categoria", 1))
            search = (query.get("buscar") or "").strip()
            if search:
                sql += " AND (p.nombre LIKE %s OR p.descripcion LIKE %s)"
                params.extend(["%" + search + "%", "%" + search + "%"])
            sql += " ORDER BY c.nombre,p.nombre"
            cur.execute(sql, params)
            return 200, cur.fetchall()

        if path == "/productos" and method == "POST":
            require_roles(user, "ADMINISTRADOR")
            require_fields(data, ["id_categoria", "nombre", "precio"])
            category_id = as_int(data["id_categoria"], "id_categoria", 1)
            price = Decimal(str(data["precio"]))
            if price <= 0:
                raise ApiError(400, "El precio debe ser mayor a cero.")
            cur.execute(
                "SELECT id_categoria FROM categorias WHERE id_categoria=%s AND activo=1",
                (category_id,),
            )
            if not cur.fetchone():
                raise ApiError(400, "La categoría no existe o está inactiva.")
            cur.execute(
                """INSERT INTO productos(id_categoria,nombre,descripcion,precio,activo)
                   VALUES(%s,%s,%s,%s,1)""",
                (category_id, data["nombre"].strip(), data.get("descripcion"), price),
            )
            return 201, {"id_producto": cur.lastrowid, "mensaje": "Producto creado."}

        product_match = re.fullmatch(r"/productos/(\d+)", path)
        if product_match:
            require_roles(user, "ADMINISTRADOR")
            product_id = int(product_match.group(1))
            if method == "PUT":
                require_fields(data, ["id_categoria", "nombre", "precio"])
                category_id = as_int(data["id_categoria"], "id_categoria", 1)
                price = Decimal(str(data["precio"]))
                if price <= 0:
                    raise ApiError(400, "El precio debe ser mayor a cero.")
                cur.execute(
                    "SELECT id_categoria FROM categorias WHERE id_categoria=%s AND activo=1",
                    (category_id,),
                )
                if not cur.fetchone():
                    raise ApiError(400, "La categoría no existe o está inactiva.")
                cur.execute(
                    """UPDATE productos SET id_categoria=%s,nombre=%s,descripcion=%s,precio=%s
                       WHERE id_producto=%s""",
                    (
                        category_id,
                        data["nombre"].strip(),
                        data.get("descripcion"),
                        price,
                        product_id,
                    ),
                )
                if cur.rowcount == 0:
                    cur.execute("SELECT id_producto FROM productos WHERE id_producto=%s", (product_id,))
                    if not cur.fetchone():
                        raise ApiError(404, "Producto no encontrado.")
                return 200, {"mensaje": "Producto actualizado."}
            if method == "PATCH":
                active = data.get("activo")
                if active not in (0, 1, False, True):
                    raise ApiError(400, "Debe enviar activo: 1 o 0.")
                cur.execute(
                    "UPDATE productos SET activo=%s WHERE id_producto=%s",
                    (int(active), product_id),
                )
                if cur.rowcount == 0:
                    cur.execute("SELECT id_producto FROM productos WHERE id_producto=%s", (product_id,))
                    if not cur.fetchone():
                        raise ApiError(404, "Producto no encontrado.")
                return 200, {"mensaje": "Estado del producto actualizado."}

    raise ApiError(404, "Ruta de catálogo no encontrada.")


def mesas_route(conn, user):
    require_roles(user, "ADMINISTRADOR", "MESERO", "CAJERO")
    with conn.cursor() as cur:
        cur.execute(
            """SELECT m.id_mesa,m.numero,m.capacidad,m.activo,
                      c.id_cuenta,
                      CASE WHEN c.id_cuenta IS NULL THEN 'DISPONIBLE' ELSE 'OCUPADA' END AS estado
               FROM mesas m
               LEFT JOIN cuentas c
                 ON c.id_mesa=m.id_mesa AND c.estado='ABIERTA'
               WHERE m.activo=1
               ORDER BY m.numero"""
        )
        return 200, cur.fetchall()


def normalize_order_type(value):
    if value in ("MESA", "Mesa", "mesa"):
        return "MESA"
    if value in ("PARA_LLEVAR", "Para llevar", "para llevar", "PARA LLEVAR"):
        return "PARA_LLEVAR"
    raise ApiError(400, "tipo debe ser MESA o PARA_LLEVAR.")


def validate_items(items):
    if not isinstance(items, list) or not items:
        raise ApiError(400, "Debe enviar al menos un producto.")
    normalized = []
    for item in items:
        if not isinstance(item, dict):
            raise ApiError(400, "Cada producto debe ser un objeto.")
        product_id = as_int(item.get("id_producto"), "id_producto", 1)
        quantity = as_int(item.get("cantidad"), "cantidad", 1)
        instructions = item.get("indicaciones") or None
        if instructions is not None and (not isinstance(instructions, str) or len(instructions) > 255):
            raise ApiError(400, "Las indicaciones no pueden superar 255 caracteres.")
        normalized.append((product_id, quantity, instructions))
    return normalized


def insert_order_items(cur, order_id, items):
    for product_id, quantity, instructions in items:
        cur.execute(
            "SELECT id_producto,precio FROM productos WHERE id_producto=%s AND activo=1",
            (product_id,),
        )
        product = cur.fetchone()
        if not product:
            raise ApiError(400, f"El producto {product_id} no existe o está inactivo.")
        cur.execute(
            """INSERT INTO detalle_orden
               (id_orden,id_producto,cantidad,precio_unitario,indicaciones)
               VALUES(%s,%s,%s,%s,%s)""",
            (order_id, product_id, quantity, product["precio"], instructions),
        )


def state_id(cur, name):
    cur.execute("SELECT id_estado FROM estados_orden WHERE nombre=%s", (name,))
    row = cur.fetchone()
    if not row:
        raise RuntimeError("No está configurado el estado de orden " + name + ".")
    return row["id_estado"]


def record_order_history(cur, order_id, user_id, old_state, new_state, note=None):
    cur.execute(
        """INSERT INTO historial_ordenes
           (id_orden,id_usuario,id_estado_anterior,id_estado_nuevo,observacion)
           VALUES(%s,%s,%s,%s,%s)""",
        (order_id, user_id, old_state, new_state, note),
    )


def create_order(conn, data, user):
    require_roles(user, "MESERO", "ADMINISTRADOR")
    require_fields(data, ["tipo", "items"])
    order_type = normalize_order_type(data["tipo"])
    items = validate_items(data["items"])
    client_name = data.get("nombre_cliente")
    table_id = None

    with conn.cursor() as cur:
        if order_type == "MESA":
            table_number = data.get("numero_mesa", data.get("mesa"))
            if table_number is None and data.get("id_mesa") is not None:
                cur.execute(
                    "SELECT id_mesa,numero FROM mesas WHERE id_mesa=%s AND activo=1",
                    (as_int(data["id_mesa"], "id_mesa", 1),),
                )
            else:
                if table_number is None:
                    raise ApiError(400, "Debe indicar numero_mesa para un pedido en mesa.")
                cur.execute(
                    "SELECT id_mesa,numero FROM mesas WHERE numero=%s AND activo=1",
                    (as_int(table_number, "numero_mesa", 1),),
                )
            table = cur.fetchone()
            if not table:
                raise ApiError(400, "La mesa no existe o está inactiva.")
            table_id = table["id_mesa"]
            cur.execute(
                """SELECT id_cuenta FROM cuentas
                   WHERE id_mesa=%s AND estado='ABIERTA' FOR UPDATE""",
                (table_id,),
            )
            account = cur.fetchone()
            if account:
                account_id = account["id_cuenta"]
            else:
                cur.execute(
                    """INSERT INTO cuentas(tipo,id_mesa,id_mesero,estado)
                       VALUES('MESA',%s,%s,'ABIERTA')""",
                    (table_id, user["id_usuario"]),
                )
                account_id = cur.lastrowid
            starting_state = "EN_ESPERA"
            client_name = None
        else:
            if not isinstance(client_name, str) or not client_name.strip():
                raise ApiError(400, "Debe indicar nombre_cliente para un pedido para llevar.")
            if len(client_name.strip()) > 120:
                raise ApiError(400, "nombre_cliente no puede superar 120 caracteres.")
            cur.execute(
                """INSERT INTO cuentas(tipo,id_mesa,id_mesero,estado)
                   VALUES('PARA_LLEVAR',NULL,%s,'ABIERTA')""",
                (user["id_usuario"],),
            )
            account_id = cur.lastrowid
            starting_state = "PENDIENTE_PAGO"

        cur.execute(
            """INSERT INTO ordenes(id_cuenta,id_mesero,id_estado,nombre_cliente)
               VALUES(%s,%s,%s,%s)""",
            (account_id, user["id_usuario"], state_id(cur, starting_state), client_name.strip() if client_name else None),
        )
        order_id = cur.lastrowid
        insert_order_items(cur, order_id, items)
        record_order_history(
            cur,
            order_id,
            user["id_usuario"],
            None,
            state_id(cur, starting_state),
            "Pedido registrado",
        )

    return 201, {
        "id_orden": order_id,
        "id_cuenta": account_id,
        "id_mesa": table_id,
        "estado": starting_state,
        "mensaje": (
            "Pedido registrado; se enviará a cocina cuando se pague."
            if starting_state == "PENDIENTE_PAGO"
            else "Pedido registrado y enviado a cocina."
        ),
    }


def order_header(cur, order_id):
    cur.execute(
        """SELECT o.id_orden,o.id_cuenta,o.id_mesero,o.id_estado,
                  eo.nombre AS estado,o.nombre_cliente,o.fecha_registro,
                  o.fecha_entrega,o.fecha_actualizacion,
                  c.tipo,c.id_mesa,m.numero AS numero_mesa,
                  u.nombre AS mesero_nombre,u.apellido AS mesero_apellido
           FROM ordenes o
           JOIN estados_orden eo ON eo.id_estado=o.id_estado
           JOIN cuentas c ON c.id_cuenta=o.id_cuenta
           LEFT JOIN mesas m ON m.id_mesa=c.id_mesa
           JOIN usuarios u ON u.id_usuario=o.id_mesero
           WHERE o.id_orden=%s""",
        (order_id,),
    )
    return cur.fetchone()


def order_items(cur, order_id):
    cur.execute(
        """SELECT d.id_detalle,d.id_producto,p.nombre AS producto,
                  d.cantidad,d.precio_unitario,d.subtotal,d.indicaciones,d.id_pago
           FROM detalle_orden d
           JOIN productos p ON p.id_producto=d.id_producto
           WHERE d.id_orden=%s ORDER BY d.id_detalle""",
        (order_id,),
    )
    return cur.fetchall()


def may_view_order(order, user):
    if user["rol"] == "ADMINISTRADOR":
        return True
    if user["rol"] == "MESERO":
        return order["id_mesero"] == user["id_usuario"]
    if user["rol"] == "CHEF":
        return order["estado"] != "PENDIENTE_PAGO"
    return False


def orders_route(conn, method, path, data, query, user):
    if path == "/pedidos" and method == "POST":
        return create_order(conn, data, user)

    if path == "/ordenes" and method == "GET":
        require_roles(user, "ADMINISTRADOR", "MESERO", "CHEF")
        sql = """SELECT o.id_orden,o.id_cuenta,o.id_mesero,eo.nombre AS estado,
                        o.nombre_cliente,o.fecha_registro,o.fecha_entrega,
                        c.tipo,m.numero AS numero_mesa,
                        u.nombre AS mesero_nombre,u.apellido AS mesero_apellido
                 FROM ordenes o
                 JOIN estados_orden eo ON eo.id_estado=o.id_estado
                 JOIN cuentas c ON c.id_cuenta=o.id_cuenta
                 LEFT JOIN mesas m ON m.id_mesa=c.id_mesa
                 JOIN usuarios u ON u.id_usuario=o.id_mesero
                 WHERE 1=1"""
        params = []
        if user["rol"] == "MESERO":
            sql += " AND o.id_mesero=%s"
            params.append(user["id_usuario"])
        elif user["rol"] == "CHEF":
            sql += " AND eo.nombre IN ('EN_ESPERA','EN_PREPARACION','LISTO_PARA_ENTREGAR')"
        if query.get("estado"):
            if query["estado"] not in ORDER_STATES:
                raise ApiError(400, "Estado de orden inválido.")
            sql += " AND eo.nombre=%s"
            params.append(query["estado"])
        sql += " ORDER BY o.fecha_registro DESC,o.id_orden DESC"
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return 200, cur.fetchall()

    match = re.fullmatch(r"/ordenes/(\d+)", path)
    if match:
        order_id = int(match.group(1))
        with conn.cursor() as cur:
            order = order_header(cur, order_id)
            if not order:
                raise ApiError(404, "Orden no encontrada.")

            if method == "GET":
                if not may_view_order(order, user):
                    raise ApiError(403, "No tienes permiso para consultar esta orden.")
                order["detalles"] = order_items(cur, order_id)
                return 200, order

            if method in ("PUT", "DELETE"):
                require_roles(user, "MESERO", "ADMINISTRADOR")
                if user["rol"] == "MESERO" and order["id_mesero"] != user["id_usuario"]:
                    raise ApiError(403, "Solo puedes modificar tus propias órdenes.")
                cur.execute(
                    """SELECT o.id_estado,eo.nombre AS estado
                       FROM ordenes o JOIN estados_orden eo ON eo.id_estado=o.id_estado
                       WHERE o.id_orden=%s FOR UPDATE""",
                    (order_id,),
                )
                locked_order = cur.fetchone()
                if not locked_order:
                    raise ApiError(404, "Orden no encontrada.")
                order["id_estado"] = locked_order["id_estado"]
                order["estado"] = locked_order["estado"]
                if order["estado"] not in ("EN_ESPERA", "PENDIENTE_PAGO"):
                    raise ApiError(409, "Solo se pueden modificar o cancelar órdenes pendientes.")
                cur.execute(
                    "SELECT id_pago FROM detalle_orden WHERE id_orden=%s AND id_pago IS NOT NULL LIMIT 1",
                    (order_id,),
                )
                if cur.fetchone():
                    raise ApiError(409, "No se puede modificar una orden que ya tiene productos pagados.")
                cur.execute(
                    "SELECT estado FROM cuentas WHERE id_cuenta=%s FOR UPDATE",
                    (order["id_cuenta"],),
                )
                account = cur.fetchone()
                if not account or account["estado"] != "ABIERTA":
                    raise ApiError(409, "La cuenta ya está cerrada.")

                if method == "PUT":
                    items = validate_items(data.get("items"))
                    cur.execute("DELETE FROM detalle_orden WHERE id_orden=%s", (order_id,))
                    insert_order_items(cur, order_id, items)
                    record_order_history(
                        cur,
                        order_id,
                        user["id_usuario"],
                        order["id_estado"],
                        order["id_estado"],
                        "Pedido modificado mientras estaba pendiente",
                    )
                    return 200, {"mensaje": "Orden pendiente actualizada."}

                cancelled_state_id = state_id(cur, "CANCELADA")
                cur.execute(
                    "UPDATE ordenes SET id_estado=%s WHERE id_orden=%s",
                    (cancelled_state_id, order_id),
                )
                record_order_history(
                    cur,
                    order_id,
                    user["id_usuario"],
                    order["id_estado"],
                    cancelled_state_id,
                    "Orden cancelada mientras estaba pendiente",
                )
                return 200, {
                    "id_orden": order_id,
                    "estado": "CANCELADA",
                    "mensaje": "Orden cancelada; se conservó en el historial.",
                }

    state_match = re.fullmatch(r"/ordenes/(\d+)/estado", path)
    if state_match and method == "PATCH":
        order_id = int(state_match.group(1))
        require_fields(data, ["estado"])
        next_state = data["estado"]
        if next_state not in ORDER_STATES:
            raise ApiError(400, "Estado de orden inválido.")
        with conn.cursor() as cur:
            order = order_header(cur, order_id)
            if not order:
                raise ApiError(404, "Orden no encontrada.")
            cur.execute(
                """SELECT o.id_estado,eo.nombre AS estado
                   FROM ordenes o JOIN estados_orden eo ON eo.id_estado=o.id_estado
                   WHERE o.id_orden=%s FOR UPDATE""",
                (order_id,),
            )
            locked = cur.fetchone()
            old_state_id = locked["id_estado"]
            current = locked["estado"]
            if user["rol"] == "CHEF":
                require_roles(user, "CHEF")
                allowed = {"EN_ESPERA": "EN_PREPARACION", "EN_PREPARACION": "LISTO_PARA_ENTREGAR"}
                expected = allowed.get(current)
            elif user["rol"] == "MESERO":
                require_roles(user, "MESERO")
                if order["id_mesero"] != user["id_usuario"]:
                    raise ApiError(403, "Solo puedes actualizar tus propias órdenes.")
                expected = "ENTREGADO" if current == "LISTO_PARA_ENTREGAR" else None
            elif user["rol"] == "ADMINISTRADOR":
                allowed = {
                    "EN_ESPERA": "EN_PREPARACION",
                    "EN_PREPARACION": "LISTO_PARA_ENTREGAR",
                    "LISTO_PARA_ENTREGAR": "ENTREGADO",
                }
                expected = allowed.get(current)
            else:
                raise ApiError(403, "No tienes permisos para actualizar órdenes.")
            if next_state != expected:
                raise ApiError(409, f"No se puede cambiar de {current} a {next_state}.")
            new_state_id = state_id(cur, next_state)
            cur.execute(
                """UPDATE ordenes SET id_estado=%s,
                          fecha_entrega=CASE WHEN %s='ENTREGADO' THEN NOW() ELSE fecha_entrega END
                   WHERE id_orden=%s""",
                (new_state_id, next_state, order_id),
            )
            record_order_history(
                cur,
                order_id,
                user["id_usuario"],
                old_state_id,
                new_state_id,
                data.get("observacion"),
            )
            return 200, {"id_orden": order_id, "estado": next_state}

    raise ApiError(404, "Ruta de órdenes no encontrada.")


def account_summary_query(cur, account_id):
    cur.execute(
        """SELECT c.id_cuenta,c.tipo,c.id_mesa,m.numero AS numero_mesa,
                  c.id_mesero,CONCAT(u.nombre,' ',u.apellido) AS mesero,
                  c.estado,c.fecha_apertura,c.fecha_cierre,
                  COALESCE(SUM(d.subtotal),0) AS total,
                  COALESCE(SUM(CASE WHEN d.id_pago IS NULL THEN d.subtotal ELSE 0 END),0)
                    AS saldo_pendiente
           FROM cuentas c
           JOIN usuarios u ON u.id_usuario=c.id_mesero
           LEFT JOIN mesas m ON m.id_mesa=c.id_mesa
           LEFT JOIN ordenes o ON o.id_cuenta=c.id_cuenta
           LEFT JOIN estados_orden eo ON eo.id_estado=o.id_estado
           LEFT JOIN detalle_orden d ON d.id_orden=o.id_orden AND eo.nombre <> 'CANCELADA'
           WHERE c.id_cuenta=%s
           GROUP BY c.id_cuenta,c.tipo,c.id_mesa,m.numero,c.id_mesero,
                    u.nombre,u.apellido,c.estado,c.fecha_apertura,c.fecha_cierre""",
        (account_id,),
    )
    return cur.fetchone()


def pending_voucher(cur, account_id):
    cur.execute(
        """SELECT d.id_detalle,d.id_orden,d.id_producto,p.nombre AS producto,
                  d.cantidad,d.precio_unitario,d.subtotal,d.indicaciones,
                  eo.nombre AS estado_orden,o.nombre_cliente
           FROM detalle_orden d
           JOIN ordenes o ON o.id_orden=d.id_orden
           JOIN estados_orden eo ON eo.id_estado=o.id_estado
           JOIN productos p ON p.id_producto=d.id_producto
           WHERE o.id_cuenta=%s AND d.id_pago IS NULL AND eo.nombre <> 'CANCELADA'
           ORDER BY o.fecha_registro,d.id_detalle""",
        (account_id,),
    )
    return cur.fetchall()


def account_routes(conn, method, path, data, query, user):
    require_roles(user, "ADMINISTRADOR", "CAJERO", "MESERO")
    if path == "/cuentas" and method == "GET":
        sql = """SELECT c.id_cuenta,c.tipo,m.numero AS numero_mesa,c.estado,
                        c.fecha_apertura,c.fecha_cierre,
                        CONCAT(u.nombre,' ',u.apellido) AS mesero,
                        COALESCE(SUM(d.subtotal),0) AS total,
                        COALESCE(SUM(CASE WHEN d.id_pago IS NULL THEN d.subtotal ELSE 0 END),0)
                          AS saldo_pendiente
                 FROM cuentas c
                 LEFT JOIN mesas m ON m.id_mesa=c.id_mesa
                 JOIN usuarios u ON u.id_usuario=c.id_mesero
                 LEFT JOIN ordenes o ON o.id_cuenta=c.id_cuenta
                 LEFT JOIN estados_orden eo ON eo.id_estado=o.id_estado
                 LEFT JOIN detalle_orden d ON d.id_orden=o.id_orden AND eo.nombre <> 'CANCELADA'
                 WHERE 1=1"""
        params = []
        if query.get("estado"):
            if query["estado"] not in ("ABIERTA", "PAGADA"):
                raise ApiError(400, "estado debe ser ABIERTA o PAGADA.")
            sql += " AND c.estado=%s"
            params.append(query["estado"])
        if query.get("numero_mesa"):
            sql += " AND m.numero=%s"
            params.append(as_int(query["numero_mesa"], "numero_mesa", 1))
        sql += """ GROUP BY c.id_cuenta,c.tipo,m.numero,c.estado,c.fecha_apertura,
                            c.fecha_cierre,u.nombre,u.apellido
                   ORDER BY c.fecha_apertura DESC"""
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return 200, cur.fetchall()

    match = re.fullmatch(r"/cuentas/(\d+)(?:/voucher)?", path)
    if match and method == "GET":
        account_id = int(match.group(1))
        with conn.cursor() as cur:
            summary = account_summary_query(cur, account_id)
            if not summary:
                raise ApiError(404, "Cuenta no encontrada.")
            pending = pending_voucher(cur, account_id)
            summary["productos_pendientes"] = pending
            return 200, summary

    payment_match = re.fullmatch(r"/cuentas/(\d+)/pagos", path)
    if payment_match and method == "GET":
        require_roles(user, "ADMINISTRADOR", "CAJERO")
        account_id = int(payment_match.group(1))
        with conn.cursor() as cur:
            cur.execute(
                """SELECT pa.id_pago,pa.id_cuenta,pa.id_cajero,pa.metodo_pago,
                          pa.importe,pa.fecha_pago,d.id_detalle,d.id_orden,
                          d.id_producto,p.nombre AS producto,d.cantidad,
                          d.precio_unitario,d.subtotal,d.indicaciones
                   FROM pagos pa
                   LEFT JOIN detalle_orden d ON d.id_pago=pa.id_pago
                   LEFT JOIN productos p ON p.id_producto=d.id_producto
                   WHERE pa.id_cuenta=%s
                   ORDER BY pa.fecha_pago,pa.id_pago,d.id_detalle""",
                (account_id,),
            )
            rows = cur.fetchall()
        payments = {}
        for row in rows:
            payment_id = row["id_pago"]
            if payment_id not in payments:
                payments[payment_id] = {
                    "id_pago": payment_id,
                    "id_cuenta": row["id_cuenta"],
                    "id_cajero": row["id_cajero"],
                    "metodo_pago": row["metodo_pago"],
                    "importe": row["importe"],
                    "fecha_pago": row["fecha_pago"],
                    "productos": [],
                }
            if row["id_detalle"] is not None:
                payments[payment_id]["productos"].append(
                    {
                        "id_detalle": row["id_detalle"],
                        "id_orden": row["id_orden"],
                        "id_producto": row["id_producto"],
                        "producto": row["producto"],
                        "cantidad": row["cantidad"],
                        "precio_unitario": row["precio_unitario"],
                        "subtotal": row["subtotal"],
                        "indicaciones": row["indicaciones"],
                    }
                )
        return 200, list(payments.values())

    if payment_match and method == "POST":
        require_roles(user, "ADMINISTRADOR", "CAJERO")
        require_fields(data, ["metodo_pago", "ids_detalle"])
        method_name = data["metodo_pago"]
        method_map = {
            "Efectivo": "EFECTIVO",
            "Tarjeta": "TARJETA",
            "Yape": "YAPE",
            "Plin": "PLIN",
        }
        method_name = method_map.get(method_name, method_name)
        if method_name not in PAYMENT_METHODS:
            raise ApiError(400, "Método de pago inválido.")
        raw_ids = data["ids_detalle"]
        if not isinstance(raw_ids, list) or not raw_ids:
            raise ApiError(400, "Seleccione al menos un producto pendiente.")
        detail_ids = sorted(set(as_int(value, "ids_detalle", 1) for value in raw_ids))
        account_id = int(payment_match.group(1))

        with conn.cursor() as cur:
            cur.execute(
                "SELECT id_cuenta,tipo,estado FROM cuentas WHERE id_cuenta=%s FOR UPDATE",
                (account_id,),
            )
            account = cur.fetchone()
            if not account:
                raise ApiError(404, "Cuenta no encontrada.")
            if account["estado"] != "ABIERTA":
                raise ApiError(409, "La cuenta ya está pagada.")

            placeholders = ",".join(["%s"] * len(detail_ids))
            cur.execute(
                f"""SELECT d.id_detalle,d.id_orden,d.subtotal,d.id_pago,o.id_estado,
                           eo.nombre AS estado_orden
                    FROM detalle_orden d
                    JOIN ordenes o ON o.id_orden=d.id_orden
                    JOIN estados_orden eo ON eo.id_estado=o.id_estado
                    WHERE o.id_cuenta=%s AND d.id_detalle IN ({placeholders})
                    FOR UPDATE""",
                [account_id] + detail_ids,
            )
            selected = cur.fetchall()
            if len(selected) != len(detail_ids):
                raise ApiError(400, "Uno o más productos no pertenecen a esta cuenta.")
            if any(row["id_pago"] is not None for row in selected):
                raise ApiError(409, "Uno o más productos ya fueron pagados.")
            if any(row["estado_orden"] == "CANCELADA" for row in selected):
                raise ApiError(409, "No se pueden pagar productos de una orden cancelada.")

            if account["tipo"] == "PARA_LLEVAR":
                cur.execute(
                    """SELECT d.id_detalle
                       FROM detalle_orden d JOIN ordenes o ON o.id_orden=d.id_orden
                       JOIN estados_orden eo ON eo.id_estado=o.id_estado
                       WHERE o.id_cuenta=%s AND d.id_pago IS NULL
                         AND eo.nombre <> 'CANCELADA' FOR UPDATE""",
                    (account_id,),
                )
                all_pending_ids = {row["id_detalle"] for row in cur.fetchall()}
                if set(detail_ids) != all_pending_ids:
                    raise ApiError(409, "El pedido para llevar debe pagarse completo antes de enviarlo a cocina.")

            amount = sum((row["subtotal"] for row in selected), Decimal("0.00"))
            if amount <= 0:
                raise ApiError(409, "El importe del pago debe ser mayor a cero.")
            cur.execute(
                """INSERT INTO pagos(id_cuenta,id_cajero,metodo_pago,importe)
                   VALUES(%s,%s,%s,%s)""",
                (account_id, user["id_usuario"], method_name, amount),
            )
            payment_id = cur.lastrowid
            cur.execute(
                f"UPDATE detalle_orden SET id_pago=%s WHERE id_detalle IN ({placeholders})",
                [payment_id] + detail_ids,
            )

            if account["tipo"] == "PARA_LLEVAR":
                for order_id in {row["id_orden"] for row in selected}:
                    row = next(row for row in selected if row["id_orden"] == order_id)
                    if row["estado_orden"] == "PENDIENTE_PAGO":
                        en_espera_id = state_id(cur, "EN_ESPERA")
                        cur.execute(
                            "UPDATE ordenes SET id_estado=%s WHERE id_orden=%s",
                            (en_espera_id, order_id),
                        )
                        record_order_history(
                            cur,
                            order_id,
                            user["id_usuario"],
                            row["id_estado"],
                            en_espera_id,
                            "Pago completo; orden enviada a cocina",
                        )

            cur.execute(
                """SELECT COUNT(*) AS total
                   FROM detalle_orden d JOIN ordenes o ON o.id_orden=d.id_orden
                   JOIN estados_orden eo ON eo.id_estado=o.id_estado
                   WHERE o.id_cuenta=%s AND d.id_pago IS NULL
                     AND eo.nombre <> 'CANCELADA'""",
                (account_id,),
            )
            pending_count = cur.fetchone()["total"]
            if pending_count == 0:
                cur.execute(
                    """UPDATE cuentas SET estado='PAGADA',fecha_cierre=NOW()
                       WHERE id_cuenta=%s""",
                    (account_id,),
                )

        return 201, {
            "id_pago": payment_id,
            "id_cuenta": account_id,
            "metodo_pago": method_name,
            "importe": amount,
            "productos_pagados": detail_ids,
            "estado_cuenta": "PAGADA" if pending_count == 0 else "ABIERTA",
            "saldo_pendiente": Decimal("0.00") if pending_count == 0 else None,
            "mensaje": "Pago registrado.",
        }

    raise ApiError(404, "Ruta de cuentas no encontrada.")


def sales_report(conn, query, user):
    require_roles(user, "ADMINISTRADOR")
    start_text = query.get("desde")
    end_text = query.get("hasta")
    if not start_text or not end_text:
        raise ApiError(400, "Indique desde y hasta en formato YYYY-MM-DD.")
    try:
        start_day = date.fromisoformat(start_text)
        end_day = date.fromisoformat(end_text)
    except (TypeError, ValueError):
        raise ApiError(400, "Las fechas deben tener formato YYYY-MM-DD.")
    if end_day < start_day:
        raise ApiError(400, "hasta no puede ser anterior a desde.")
    # The report dates come from the Peru-local date inputs, while RDS stores
    # these DATETIME values using its UTC session. Convert both local day
    # boundaries to UTC so the full selected dates are included.
    lima_utc_offset = timedelta(hours=5)
    start_at = datetime.combine(start_day, time.min) + lima_utc_offset
    end_exclusive = datetime.combine(end_day + timedelta(days=1), time.min) + lima_utc_offset

    with conn.cursor() as cur:
        cur.execute(
            """SELECT metodo_pago,COUNT(*) AS cantidad_pagos,SUM(importe) AS total
               FROM pagos WHERE fecha_pago >= %s AND fecha_pago < %s
               GROUP BY metodo_pago ORDER BY metodo_pago""",
            (start_at, end_exclusive),
        )
        by_method = cur.fetchall()
        cur.execute(
            """SELECT p.id_producto,p.nombre,
                      SUM(d.cantidad) AS unidades,SUM(d.subtotal) AS monto
               FROM detalle_orden d
               JOIN pagos pa ON pa.id_pago=d.id_pago
               JOIN productos p ON p.id_producto=d.id_producto
               WHERE pa.fecha_pago >= %s AND pa.fecha_pago < %s
               GROUP BY p.id_producto,p.nombre
               ORDER BY unidades DESC,monto DESC""",
            (start_at, end_exclusive),
        )
        top_products = cur.fetchall()
        cur.execute(
            """SELECT DATE(fecha_pago) AS fecha,COUNT(*) AS cantidad_pagos,
                      SUM(importe) AS total
               FROM pagos WHERE fecha_pago >= %s AND fecha_pago < %s
               GROUP BY DATE(fecha_pago) ORDER BY fecha""",
            (start_at, end_exclusive),
        )
        by_day = cur.fetchall()
        cur.execute(
            """SELECT CONCAT(u.nombre,' ',u.apellido) AS mesero,
                      COUNT(pa.id_pago) AS cantidad_pagos,SUM(pa.importe) AS total
               FROM pagos pa
               JOIN cuentas c ON c.id_cuenta=pa.id_cuenta
               JOIN usuarios u ON u.id_usuario=c.id_mesero
               WHERE pa.fecha_pago >= %s AND pa.fecha_pago < %s
               GROUP BY c.id_mesero,u.nombre,u.apellido
               ORDER BY total DESC""",
            (start_at, end_exclusive),
        )
        by_waiter = cur.fetchall()
        cur.execute(
            """SELECT pa.id_pago,pa.id_cuenta,pa.fecha_pago,pa.metodo_pago,pa.importe,
                      c.tipo,m.numero AS numero_mesa,
                      CONCAT(u.nombre,' ',u.apellido) AS mesero
               FROM pagos pa
               JOIN cuentas c ON c.id_cuenta=pa.id_cuenta
               LEFT JOIN mesas m ON m.id_mesa=c.id_mesa
               JOIN usuarios u ON u.id_usuario=c.id_mesero
               WHERE pa.fecha_pago >= %s AND pa.fecha_pago < %s
               ORDER BY pa.fecha_pago DESC,pa.id_pago DESC""",
            (start_at, end_exclusive),
        )
        payment_history = cur.fetchall()
    total = sum((row["total"] for row in by_method), Decimal("0.00"))
    return 200, {
        "desde": start_day.isoformat(),
        "hasta": end_day.isoformat(),
        "total_ventas": total,
        "por_metodo": by_method,
        "por_dia": by_day,
        "por_mesero": by_waiter,
        "productos_mas_vendidos": top_products,
        "historial_pagos": payment_history,
    }


def lambda_handler(event, context):
    conn = None
    try:
        method, path, data, query, headers = parse_event(event)
        if method == "OPTIONS":
            return response(204)

        if path == "/auth/login" and method == "POST":
            conn = get_connection()
            result = login(conn, data)
            conn.commit()
            return response(200, result)

        if path == "/productos" and method == "GET":
            conn = get_connection()
            status, result = catalog_routes(conn, method, path, data, query, None)
            conn.commit()
            return response(status, result)

        conn = get_connection()
        user = get_user_from_token(conn, headers)

        if path == "/auth/me" and method == "GET":
            status, result = 200, {
                "id_usuario": user["id_usuario"],
                "nombre": user["nombre"],
                "apellido": user["apellido"],
                "usuario": user["usuario"],
                "correo": user["correo"],
                "rol": user["rol"],
                "activo": user["activo"],
            }
        elif path == "/mesas" and method == "GET":
            status, result = mesas_route(conn, user)
        elif path == "/usuarios" or path.startswith("/usuarios/"):
            status, result = user_routes(conn, method, path, data, query, user)
        elif (
            path == "/categorias"
            or path.startswith("/categorias/")
            or path == "/productos"
            or path.startswith("/productos/")
        ):
            status, result = catalog_routes(conn, method, path, data, query, user)
        elif path == "/pedidos" or path == "/ordenes" or path.startswith("/ordenes/"):
            status, result = orders_route(conn, method, path, data, query, user)
        elif path == "/cuentas" or path.startswith("/cuentas/"):
            status, result = account_routes(conn, method, path, data, query, user)
        elif path == "/reportes/ventas" and method == "GET":
            status, result = sales_report(conn, query, user)
        else:
            raise ApiError(404, "Endpoint no encontrado.")

        conn.commit()
        return response(status, result)
    except ApiError as exc:
        if conn:
            conn.rollback()
        return response(exc.status, {"mensaje": exc.message})
    except pymysql.err.IntegrityError as exc:
        if conn:
            conn.rollback()
        logger.warning("Error de integridad MySQL: %s", exc)
        if getattr(exc, "args", [None])[0] == 1062:
            return response(409, {"mensaje": "Ya existe un registro con ese dato único."})
        return response(409, {"mensaje": "La operación viola una relación o restricción de la base de datos."})
    except (ValueError, TypeError, ArithmeticError) as exc:
        if conn:
            conn.rollback()
        return response(400, {"mensaje": str(exc)})
    except Exception:
        if conn:
            conn.rollback()
        logger.exception("Error no controlado en Lambda MY SAM")
        return response(500, {"mensaje": "Error interno del servidor."})
    finally:
        if conn:
            conn.close()
