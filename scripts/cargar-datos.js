// =====================================================================
// scripts/cargar-datos.js  -  Sembrado de la base ReproStage
// ---------------------------------------------------------------------
// Qué hace: borra y vuelve a crear las 4 colecciones y carga los JSON
// de scripts/data/ (un archivo por colección).
//
// Cómo se ejecuta (desde la RAÍZ del repositorio, para que las rutas
// relativas funcionen):
//   mongosh "<cadena del replica set>" -u <admin> --authenticationDatabase admin --file scripts/cargar-datos.js
// (la cadena exacta y los usuarios están en la Sección 5 del README)
//
// Los JSON están en formato EJSON ({"$oid": ...}, {"$date": ...}) para
// que los ids y las fechas se guarden como ObjectId y Date reales.
// =====================================================================
const fs = require("fs");
const proyecto = db.getSiblingDB("ReproStage");

function leer(nombre) {
  // Ruta relativa a la raíz del repo
  return EJSON.parse(fs.readFileSync("scripts/data/" + nombre + ".json", "utf8"));
}

// 1) Colecciones comunes: se recrean para que el script sea repetible
["clientes", "vehiculos", "intervenciones"].forEach(nombre => {
  proyecto.getCollection(nombre).drop();
  proyecto.createCollection(nombre);
  const docs = leer(nombre);
  const r = proyecto.getCollection(nombre).insertMany(docs);
  print(nombre + ": " + Object.keys(r.insertedIds).length + " documentos insertados");
});

// 2) Telemetría: colección de series temporales
//    timeField = campo con la fecha de cada lectura
//    metaField = datos que identifican la serie (vehículo, intervención, tipo de prueba)
proyecto.telemetria.drop();
proyecto.createCollection("telemetria", {
  timeseries: { timeField: "timestamp", metaField: "metadata", granularity: "seconds" }
});
const lecturas = leer("telemetria");
const rt = proyecto.telemetria.insertMany(lecturas);
print("telemetria: " + Object.keys(rt.insertedIds).length + " documentos insertados");

// 3) Índices que sostienen los patrones de acceso
proyecto.vehiculos.createIndex({ dominio: 1 }, { unique: true });
proyecto.intervenciones.createIndex({ vehiculo_id: 1, fecha: -1 });
print("Índices creados. Carga finalizada.");
