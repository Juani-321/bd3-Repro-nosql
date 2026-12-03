// =====================================================================
// scripts/insercion-continua.js  -  Prueba de failover (Sección 7)
// ---------------------------------------------------------------------
// Inserta una lectura de telemetría por segundo (hasta 120) conectado
// a la cadena del replica set COMPLETO, e imprime en cada vuelta qué
// nodo es el primario. Mientras corre, se simula la caída del primario
// y se observa cómo el secundario toma su lugar y las inserciones
// continúan.
//
// Se ejecuta desde la raíz del repo, con el usuario de aplicación:
//   mongosh "mongodb://localhost:28017,localhost:28018,localhost:28019/?replicaSet=rsReproStage&authSource=admin" -u usuarioTaller -p --file scripts\insercion-continua.js
//
// Cómo simular la caída (en OTRA ventana de PowerShell):
//   Get-NetTCPConnection -LocalPort 28017 -State Listen | Select-Object OwningProcess
//   Stop-Process -Id <PID> -Force        # "muerte" abrupta, no apagado ordenado
// =====================================================================
use("ReproStage");

const TOTAL = 120;          // cantidad de inserciones
const PAUSA_MS = 1000;      // una por segundo

// Cada lectura se asocia a un vehículo e intervención que ya existen en el sembrado
const metadata = {
  vehiculo_id: ObjectId("6aa100000000000000000001"),
  intervencion_id: ObjectId("6ab100000000000000000001"),
  tipo_prueba: "Inserción continua - prueba de failover"
};

let ok = 0, fallidas = 0;
for (let i = 1; i <= TOTAL; i++) {
  const hora = new Date().toISOString().substring(11, 19);
  try {
    // w:1 -> se confirma con el primario actual. Con un árbitro, mientras el
    // primario original está caído solo queda UN nodo con datos, y w:"majority"
    // no se podría confirmar (ver consigna).
    db.telemetria.insertOne({
      timestamp: new Date(),
      metadata: metadata,
      mediciones: {
        rpm: 3000 + Math.floor(Math.random() * 3000),
        presion_turbo_bar: Number((0.8 + Math.random() * 0.8).toFixed(2)),
        temperatura_aceite_c: 85 + Math.floor(Math.random() * 20),
        voltaje_alternador: Number((13.8 + Math.random() * 0.5).toFixed(1))
      }
    }, { writeConcern: { w: 1 } });
    ok++;
    print(hora + "  #" + i + "  OK   | primario actual: " + db.hello().primary);
  } catch (e) {
    fallidas++;
    print(hora + "  #" + i + "  ERROR | " + e.message);
  }
  sleep(PAUSA_MS);
}
print("\nFin de la prueba. Inserciones OK: " + ok + " | con error: " + fallidas);
