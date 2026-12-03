// =====================================================================
// scripts/transaccion.js  -  Transacción ACID de varios documentos
// ---------------------------------------------------------------------
// PROCESO CRÍTICO: registrar una reprogramación. Tiene que pasar TODO
// o NADA, porque si queda a medias la base se vuelve inconsistente:
//   1) crear la intervención (colección intervenciones)
//   2) actualizar el estado del vehículo: stage y potencia (vehiculos)
//   3) sumar 1 al contador de reprogramaciones del dueño (clientes)
//   REGLA DE NEGOCIO: la potencia estimada no puede superar los 400 hp
//   (límite de homologación del taller). Se verifica DESPUÉS de las
//   escrituras: si se viola, se hace abortTransaction() y los 3 cambios
//   desaparecen.
//
// Requisitos: replica set con los 3 nodos funcionando (las transacciones
// necesitan replica set). Se ejecuta con el usuario de aplicación:
//
//   Ambos escenarios:
//     mongosh "<cadena del replica set>" -u usuarioTaller -p --file scripts\transaccion.js
//   Solo uno (PowerShell):
//     $env:ESCENARIO="exito"; mongosh "<cadena>" -u usuarioTaller -p --file scripts\transaccion.js
//     $env:ESCENARIO="fallo"; mongosh "<cadena>" -u usuarioTaller -p --file scripts\transaccion.js
//
// Para volver a los datos originales: scripts\cargar-datos.js
// =====================================================================
use("ReproStage");

const DOMINIO = "AA789GH";             // Volkswagen Gol Trend
const CLIENTE = "Hernán Bustos";       // su propietario
const LIMITE_HP = 400;                 // regla de negocio
const ESCENARIO = (typeof process !== "undefined" && process.env.ESCENARIO) || "ambos";

// Muestra el estado de los 3 documentos que toca el proceso.
// Se lee con db (FUERA de cualquier transacción): es lo que "ve" el resto del mundo.
function foto(titulo) {
  print("--- " + titulo + " ---");
  printjson(db.vehiculos.findOne({ dominio: DOMINIO }, { _id: 0, dominio: 1, estado_actual: 1 }));
  printjson(db.clientes.findOne({ nombre: CLIENTE }, { _id: 0, nombre: 1, repros_realizadas: 1 }));
  print("Intervenciones del vehículo: " + db.intervenciones.countDocuments({ dominio_vehiculo: DOMINIO }));
}

function reprogramar(nuevaPotencia) {
  const sesion = db.getMongo().startSession();
  // IMPORTANTE: todas las operaciones van por la base DE LA SESIÓN.
  // Si se usara "db", la operación quedaría fuera de la transacción.
  const bd = sesion.getDatabase("ReproStage");
  try {
    sesion.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });

    const vehiculo = bd.vehiculos.findOne({ dominio: DOMINIO });

    // 1) Crear la intervención
    bd.intervenciones.insertOne({
      vehiculo_id: vehiculo._id,
      dominio_vehiculo: DOMINIO,
      fecha: new Date(),
      tipo_trabajo: "Reprogramación",
      descripcion_general: "Stage 1 registrado mediante transacción",
      modificaciones: [{ componente: "ECU", accion: "Flasheo", detalle: "Stage 1" }],
      costo_total: 150000,
      estado: "Completada",
      mecanico_responsable: "Martín"
    });

    // 2) Actualizar el estado actual del vehículo
    bd.vehiculos.updateOne(
      { _id: vehiculo._id },
      { $set: { "estado_actual.nivel_stage": 1, "estado_actual.potencia_estimada_hp": nuevaPotencia } }
    );

    // 3) Sumar 1 al contador del cliente dueño del vehículo
    bd.clientes.updateOne(
      { _id: vehiculo.propietario.cliente_id },
      { $inc: { repros_realizadas: 1 } }
    );

    // Aislamiento: dentro de la sesión se ven los cambios propios; afuera todavía no
    const dentro = bd.vehiculos.findOne({ _id: vehiculo._id }).estado_actual.potencia_estimada_hp;
    const fuera = db.vehiculos.findOne({ _id: vehiculo._id }).estado_actual.potencia_estimada_hp;
    print("Antes de confirmar -> potencia dentro de la transacción: " + dentro + " hp | vista desde afuera: " + fuera + " hp");

    // REGLA DE NEGOCIO verificada a mitad del proceso (ya se hicieron 3 escrituras)
    if (dentro > LIMITE_HP) {
      throw new Error("Regla violada: " + dentro + " hp supera el límite de " + LIMITE_HP + " hp");
    }

    sesion.commitTransaction();
    print("RESULTADO: commitTransaction() -> transacción CONFIRMADA");
  } catch (e) {
    print("ERROR: " + e.message);
    sesion.abortTransaction();
    print("RESULTADO: abortTransaction() -> transacción ABORTADA, se descartaron las 3 escrituras");
  } finally {
    sesion.endSession();
  }
}

if (ESCENARIO === "exito" || ESCENARIO === "ambos") {
  print("\n=========== ESCENARIO 1: ÉXITO (105 hp, dentro del límite) ===========");
  foto("ANTES");
  reprogramar(105);
  foto("DESPUÉS");
}

if (ESCENARIO === "fallo" || ESCENARIO === "ambos") {
  print("\n=========== ESCENARIO 2: FALLO PROVOCADO (450 hp, viola la regla) ===========");
  foto("ANTES");
  reprogramar(450);
  foto("DESPUÉS (tiene que ser idéntico al ANTES)");
}
