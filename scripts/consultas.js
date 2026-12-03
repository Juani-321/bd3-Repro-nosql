// =====================================================================
// scripts/consultas.js  -  Las 8 consultas MQL del proyecto ReproStage
// ---------------------------------------------------------------------
// Se ejecuta con el USUARIO DE APLICACIÓN (no con el administrador),
// contra el replica set completo, desde la raíz del repositorio:
//
//   mongosh "mongodb://localhost:28017,localhost:28018,localhost:28019/?replicaSet=rsReproStage&authSource=admin" -u usuarioTaller -p --file scripts\consultas.js
//
// Para sacar una captura por consulta, también se puede abrir mongosh
// con esa misma cadena y pegar de a un bloque.
// Las escrituras (6, 7 y 8) modifican datos: para volver al estado
// inicial se vuelve a correr scripts/cargar-datos.js.
// =====================================================================
use("ReproStage");

// ---------------------------------------------------------------------
// LECTURA 1 - Filtro por coincidencia exacta
// Problema de negocio: segmentar la base de clientes por marca para
// ofrecer repuestos y kits específicos (ej.: todos los Volkswagen).
// ---------------------------------------------------------------------
print("\n=== L1: vehículos de la marca Volkswagen ===");
printjson(db.vehiculos.find({ marca: "Volkswagen" }).toArray());

// ---------------------------------------------------------------------
// LECTURA 2 - Operadores de comparación sobre número y fecha
// Problema de negocio: ¿qué trabajos de alto valor (más de $200.000)
// se facturaron desde el 1 de septiembre? Sirve para el cierre
// de facturación del período.
// ---------------------------------------------------------------------
print("\n=== L2: intervenciones de más de $200.000 desde el 01/09/2026 ===");
printjson(db.intervenciones.find({
  costo_total: { $gt: 200000 },
  fecha: { $gte: ISODate("2026-09-01T00:00:00Z") }
}).toArray());

// ---------------------------------------------------------------------
// LECTURA 3 - Propiedades anidadas con notación de punto
// Problema de negocio: encontrar los autos que hoy están en Stage 2
// para ofrecerles el paso a Stage 3 (hardware compatible).
// ---------------------------------------------------------------------
print("\n=== L3: vehículos actualmente en Stage 2 ===");
printjson(db.vehiculos.find({ "estado_actual.nivel_stage": 2 }).toArray());

// ---------------------------------------------------------------------
// LECTURA 4 - Proyección que excluye explícitamente el _id
// Problema de negocio: listado limpio para el tablero de recepción
// (dominio, marca, modelo y dueño), sin metadatos internos.
// ---------------------------------------------------------------------
print("\n=== L4: tablero de recepción (sin _id) ===");
printjson(db.vehiculos.find(
  {},
  { _id: 0, dominio: 1, marca: 1, modelo: 1, "propietario.nombre": 1 }
).toArray());

// ---------------------------------------------------------------------
// LECTURA 5 - Filtro sobre elementos de una lista con $elemMatch
// Problema de negocio: auditar los trabajos donde se flasheó la ECU
// con un mapa Stage 2 (las dos condiciones sobre el MISMO elemento
// del array modificaciones).
// ---------------------------------------------------------------------
print("\n=== L5: intervenciones con flasheo de ECU en Stage 2 ===");
printjson(db.intervenciones.find({
  modificaciones: { $elemMatch: { componente: "ECU", accion: "Flasheo", detalle: /^Stage 2/ } }
}).toArray());

// ---------------------------------------------------------------------
// ESCRITURA 1 - $set: modifica campos existentes y agrega uno nuevo
// Problema de negocio: el Renault Clio terminó su Stage 1 en el
// taller; se actualiza su estado y se agrega la próxima revisión
// (propiedad nueva que antes no existía en el documento).
// ---------------------------------------------------------------------
print("\n=== E1: $set sobre el Renault Clio (AF444DD) ===");
print("ANTES:");
printjson(db.vehiculos.findOne({ dominio: "AF444DD" }, { _id: 0, dominio: 1, estado_actual: 1, proxima_revision_km: 1 }));
printjson(db.vehiculos.updateOne(
  { dominio: "AF444DD" },
  { $set: { "estado_actual.nivel_stage": 1, "estado_actual.potencia_estimada_hp": 90, proxima_revision_km: 5000 } }
));
print("DESPUÉS:");
printjson(db.vehiculos.findOne({ dominio: "AF444DD" }, { _id: 0, dominio: 1, estado_actual: 1, proxima_revision_km: 1 }));

// ---------------------------------------------------------------------
// ESCRITURA 2 - $inc: actualización atómica de un contador
// Problema de negocio: sumar 1 al contador de reprogramaciones del
// cliente dueño del Clio (programa de fidelidad). $inc es atómico:
// no hace falta leer el valor antes de escribirlo.
// ---------------------------------------------------------------------
print("\n=== E2: $inc en repros_realizadas de Diego Salvatierra ===");
print("ANTES:");
printjson(db.clientes.findOne({ nombre: "Diego Salvatierra" }, { _id: 0, nombre: 1, repros_realizadas: 1 }));
printjson(db.clientes.updateOne(
  { nombre: "Diego Salvatierra" },
  { $inc: { repros_realizadas: 1 } }
));
print("DESPUÉS:");
printjson(db.clientes.findOne({ nombre: "Diego Salvatierra" }, { _id: 0, nombre: 1, repros_realizadas: 1 }));

// ---------------------------------------------------------------------
// ESCRITURA 3 - Eliminación segura con filtro estricto
// Problema de negocio: depurar las intervenciones que el cliente
// canceló antes de ingresar (sin costo). Primero se CUENTA con el
// mismo filtro; recién si el número es el esperado se borra.
// ---------------------------------------------------------------------
print("\n=== E3: borrado seguro de intervenciones canceladas ===");
const filtroCanceladas = { estado: "Cancelada", costo_total: 0 };
print("Cantidad que coincide con el filtro (debe ser 1): " + db.intervenciones.countDocuments(filtroCanceladas));
printjson(db.intervenciones.deleteMany(filtroCanceladas));
print("Cantidad restante con ese filtro: " + db.intervenciones.countDocuments(filtroCanceladas));
