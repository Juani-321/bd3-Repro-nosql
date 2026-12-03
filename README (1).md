# ReproStage: Sistema de Gestión de Telemetría y Reprogramación Automotriz

**Examen final · Bases de Datos III · Universidad Champagnat, Campus Sede Este**
**Alumno:** Flament Juan Ignacio · **Profesor:** Lic. Ignacio G. Fontaine Digier

> Todos los datos de ejemplo (clientes, teléfonos, patentes, correos) son inventados.
> No hay contraseñas ni archivos de clave en este repositorio.

**Índice**
1. [Presentación](#1-presentación)
2. [Modelo de datos](#2-modelo-de-datos)
3. [Cambios en el modelo](#3-cambios-en-el-modelo)
4. [Arquitectura](#4-arquitectura)
5. [Puesta en marcha](#5-puesta-en-marcha)
6. [Consultas MQL](#6-consultas-mql)
7. [Bitácora del failover](#7-bitácora-del-failover)
8. [Transacción ACID](#8-transacción-acid)
9. [Reporte de seguridad](#9-reporte-de-seguridad)
10. [Conclusiones](#10-conclusiones)

---

## 1. Presentación

### Contexto
Los talleres de potenciación automotriz (reprogramación de ECU en niveles Stage 1, 2 y 3, cambio de turbos, escapes e inyectores) necesitan llevar el historial de modificaciones de cada vehículo y medir, con pruebas en rodillo o en calle, qué impacto tuvo cada trabajo en el rendimiento.

### El problema
Cada vehículo es distinto: uno funciona a GNC, otro tiene turbo con un límite de presión propio, otro tiene un equipo de audio instalado. Los sensores también cambian entre marcas y años: un auto de 2010 no informa lo mismo que uno de 2021. En un modelo relacional esto obliga a tablas rígidas con muchas columnas nulas o a un esquema de atributos genéricos difícil de consultar.

### Rol de la base de datos
MongoDB es el núcleo del sistema. Permite:
1. Guardar vehículos con estructuras flexibles: cada documento incluye solo los datos que ese auto realmente tiene.
2. Registrar el historial de intervenciones con sus tareas anidadas.
3. Almacenar grandes volúmenes de lecturas de sensores como series temporales.
4. Mantenerse disponible ante la caída de un servidor (replica set), garantizar la consistencia de procesos críticos (transacciones) y proteger los datos (autenticación y roles).

### Por qué un modelo orientado a documentos
- **Esquema flexible:** los campos opcionales (`sistema_combustible_alternativo`, `modificaciones_audio`, `garantia_dias`) existen solo en los documentos que los necesitan.
- **Datos que se leen juntos se guardan juntos:** una intervención y sus tareas son un único documento, y se leen en una sola operación.
- **Series temporales nativas:** las lecturas de sensores son un caso de uso para el que MongoDB tiene un tipo de colección específico.
- **Alta disponibilidad integrada:** los replica sets forman parte del motor, sin herramientas externas.

---

## 2. Modelo de datos

La base se llama **`ReproStage`** y tiene cuatro colecciones.

| Colección | Tipo | Documentos en el sembrado | Rol |
|---|---|---|---|
| `clientes` | común, **principal** | 10 | Dueños de los vehículos |
| `vehiculos` | común, **principal** | 10 | Ficha y estado actual de cada auto |
| `intervenciones` | común, **principal** | 12 | Trabajos realizados, con sus tareas |
| `telemetria` | **time series** | 30 | Lecturas de sensores durante las pruebas |

Las tres colecciones principales (las que representan las entidades centrales del dominio) tienen más de 10 documentos. `telemetria` tiene 30 lecturas.

### 2.1 Colección `clientes`

| Campo | Tipo | Descripción |
|---|---|---|
| `_id` | ObjectId | Identificador |
| `nombre` | string | Nombre completo |
| `telefono` | string | Teléfono de contacto |
| `email` | string | Correo electrónico |
| `ciudad` | string | Ciudad de residencia |
| `fecha_alta` | Date | Fecha de alta como cliente |
| `repros_realizadas` | int | Contador de reprogramaciones completadas |

```js
{
  _id: ObjectId("6ac100000000000000000003"),
  nombre: "Hernán Bustos",
  telefono: "+54 9 261 555-0103",
  email: "hernan.bustos@example.com",
  ciudad: "San Martín",
  fecha_alta: ISODate("2025-07-08T00:00:00.000Z"),
  repros_realizadas: 0
}
```

**Patrón de acceso:** mostrar la ficha de un cliente y actualizar su contador de reprogramaciones cuando se completa un trabajo (Escritura 2 y transacción de la Sección 8).

### 2.2 Colección `vehiculos`

| Campo | Tipo | Descripción |
|---|---|---|
| `_id` | ObjectId | Identificador |
| `dominio` | string | Patente (índice único) |
| `marca`, `modelo`, `motor` | string | Datos del vehículo |
| `anio` | int | Año de fabricación |
| `propietario` | subdocumento | `cliente_id`, `nombre`, `telefono` (referencia extendida) |
| `estado_actual` | subdocumento | `nivel_stage` (0 a 3) y `potencia_estimada_hp` |
| `presion_turbo_max_bar` | double, **opcional** | Solo en autos con turbo |
| `sistema_combustible_alternativo` | subdocumento, **opcional** | Solo en autos a GNC |
| `modificaciones_audio` | subdocumento, **opcional** | Solo en autos con equipo de audio instalado |

```js
{
  _id: ObjectId("6aa100000000000000000003"),
  dominio: "AA789GH",
  marca: "Volkswagen",
  modelo: "Gol Trend",
  anio: 2014,
  motor: "1.6",
  propietario: {
    cliente_id: ObjectId("6ac100000000000000000003"),
    nombre: "Hernán Bustos",
    telefono: "+54 9 261 555-0103"
  },
  estado_actual: { nivel_stage: 0, potencia_estimada_hp: 92 },
  sistema_combustible_alternativo: { tipo: "GNC", generacion: "5ta", capacidad_m3: 14 }
}
```

**Patrones de acceso:**
- Tablero de recepción: listar los autos ingresados junto con su dueño (Lectura 4).
- Buscar por patente (índice único sobre `dominio`).
- Segmentar por marca o por nivel de Stage (Lecturas 1 y 3).

### 2.3 Colección `intervenciones`

| Campo | Tipo | Descripción |
|---|---|---|
| `_id` | ObjectId | Identificador |
| `vehiculo_id` | ObjectId | Referencia al vehículo |
| `dominio_vehiculo` | string | Patente copiada del vehículo, para listar sin `$lookup` |
| `fecha` | Date | Fecha del trabajo |
| `tipo_trabajo` | string | Reprogramación, Potenciación, Mantenimiento o Diagnóstico |
| `descripcion_general` | string | Resumen del trabajo |
| `modificaciones` | array de subdocumentos | Tareas: `componente`, `accion`, `detalle` (de 1 a 3 por intervención) |
| `costo_total` | int | Costo en pesos |
| `estado` | string | Completada, En progreso o Cancelada |
| `mecanico_responsable` | string | Quién hizo el trabajo |
| `garantia_dias` | int, **opcional** | Solo en trabajos con garantía |

```js
{
  _id: ObjectId("6ab100000000000000000002"),
  vehiculo_id: ObjectId("6aa100000000000000000002"),
  dominio_vehiculo: "AD456EF",
  fecha: ISODate("2026-09-15T14:00:00.000Z"),
  tipo_trabajo: "Reprogramación",
  descripcion_general: "Stage 2 con escape modificado",
  modificaciones: [
    { componente: "ECU", accion: "Flasheo", detalle: "Stage 2 y Pops & Bangs" },
    { componente: "Escape", accion: "Modificación", detalle: "Instalación de Downpipe" }
  ],
  costo_total: 350000,
  estado: "Completada",
  mecanico_responsable: "Lucía",
  garantia_dias: 60
}
```

**Patrones de acceso:**
- Historial de un vehículo ordenado por fecha (índice `{ vehiculo_id: 1, fecha: -1 }`).
- Trabajos de alto valor en un período para la facturación (Lectura 2).
- Auditar flasheos de ECU por nivel de Stage (Lectura 5).
- Depurar intervenciones canceladas (Escritura 3).

### 2.4 Colección `telemetria` (serie temporal)

Se creó con `timeField: "timestamp"`, `metaField: "metadata"` y `granularity: "seconds"`.

| Campo | Tipo | Descripción |
|---|---|---|
| `timestamp` | Date | Momento de la lectura (campo de tiempo de la serie) |
| `metadata` | subdocumento | `vehiculo_id`, `intervencion_id` y `tipo_prueba`: identifican la serie |
| `mediciones` | subdocumento | Sensores. **Cambian según el vehículo** |

```js
{
  timestamp: ISODate("2026-09-22T16:00:00.000Z"),
  metadata: {
    vehiculo_id: ObjectId("6aa100000000000000000004"),
    intervencion_id: ObjectId("6ab100000000000000000004"),
    tipo_prueba: "Prueba en rodillo - Post Repro"
  },
  mediciones: { rpm: 3000, presion_turbo_bar: 1.0, temperatura_aceite_c: 88, afr: 13.2 }
}
```

**Patrón de acceso:** graficar la evolución de RPM, presión y temperatura de una prueba, y obtener picos en una franja de tiempo (por ejemplo, el máximo de RPM de una intervención).

### 2.5 Anidar o referenciar: decisiones y justificación

| Decisión | Qué se hizo | Por qué |
|---|---|---|
| Tareas dentro de la intervención | **Anidado** (`modificaciones[]`) | Siempre se consultan juntas al abrir una orden de trabajo. Son pocas (1 a 3) y no crecen sin límite. Una sola lectura trae todo. |
| Intervenciones del vehículo | **Referenciado** (`vehiculo_id`) | Un vehículo acumula intervenciones durante años: anidarlas haría crecer el documento sin control (límite de 16 MB) y complicaría consultas como "los trabajos de la última semana". |
| Dueño dentro del vehículo | **Referencia extendida** (`propietario` con `cliente_id`, `nombre`, `telefono`) | El tablero de recepción lista autos con su dueño en cada pantalla. Copiar el nombre y el teléfono evita un `$lookup` constante. Son datos de baja mutabilidad y la colección `clientes` sigue siendo la fuente de verdad. |
| `estado_actual` dentro del vehículo | **Anidado** | Es pequeño y siempre se muestra junto al vehículo. Es una foto del estado actual que se actualiza con cada trabajo. |
| Patente dentro de la intervención | **Duplicada** (`dominio_vehiculo`) | Permite listar intervenciones mostrando la patente sin consultar otra colección. |
| Lecturas de sensores | **Colección time series aparte** | Volumen alto y crecimiento continuo: las colecciones de series temporales comprimen mejor y aceleran las consultas por rango de tiempo. Se vinculan al resto con `vehiculo_id` e `intervencion_id` en `metadata`. |

### 2.6 Documentos con variaciones de estructura (justificadas por el negocio)

| Documento | Variación | Por qué |
|---|---|---|
| `vehiculos` · AA789GH (Gol Trend) y AE333CC (Palio) | Tienen `sistema_combustible_alternativo` | Solo los autos convertidos a GNC tienen ese equipo |
| `vehiculos` · AF111AA (Vento) y AH666FF (Ranger) | Tienen `modificaciones_audio` (el Vento con `subwoofer: true`, la Ranger con `false`) | El equipo de audio es una modificación que solo algunos autos tienen |
| `vehiculos` · AB123CD, AD456EF, AF111AA, AG555EE, AH666FF y AI777GG | Tienen `presion_turbo_max_bar`; el Focus, el Gol, el Palio y el Clio no | Solo los autos con turbo tienen un límite de presión |
| `intervenciones` · 5 de las 12 | Tienen `garantia_dias` | Solo algunos trabajos incluyen garantía |
| `intervenciones` · todas | `modificaciones` tiene entre 1 y 3 elementos | Cada trabajo tiene una cantidad distinta de tareas |
| `telemetria` · 5 vehículos | Cada uno informa sensores distintos: `voltaje_alternador` (Peugeot 307), `presion_objetivo_bar` (Cruze), `presion_gnc_bar` (Gol Trend), `afr` (Vento), `temp_escape_c` (Hilux) | Cada marca y año reporta sensores distintos |

---

## 3. Cambios en el modelo

El diseño original (Fase 1) tenía tres colecciones: `vehiculos`, `intervenciones` y `telemetria`. Para esta versión final se hicieron los siguientes cambios:

| Cambio | Motivo |
|---|---|
| **Se agregó la colección `clientes`** | En la Fase 1, `propietario.cliente_id` apuntaba a una colección que no existía. Ahora hay una fuente de verdad para los datos del dueño, y la referencia extendida del vehículo tiene a qué referirse. También guarda el contador `repros_realizadas`. |
| **`intervenciones` referencia al vehículo con `vehiculo_id` (ObjectId)** y copia la patente en `dominio_vehiculo` | Se mantiene la referencia por id (integridad) y se duplica la patente para mostrarla sin `$lookup`. |
| **Campos nuevos en `intervenciones`:** `costo_total`, `estado`, `garantia_dias` (opcional) | Las consultas del negocio necesitan facturación y estado del trabajo (Lecturas 2 y Escritura 3). |
| **Campos nuevos en `vehiculos`:** `anio` y los opcionales `sistema_combustible_alternativo` y `modificaciones_audio` | Hacen visible la flexibilidad del esquema justificada por el negocio. |
| **`fecha` y `timestamp` como tipo Date**, no como texto | Permite comparar fechas con `$gt` y `$gte`, y es obligatorio para la colección de series temporales. |
| **`telemetria` se crea explícitamente como time series** (`timeField`, `metaField`, `granularity`) | En la Fase 1 era una decisión de diseño. Ahora está implementada y verificada. |
| **El sembrado usa EJSON** (`$oid`, `$date`) | Para que los identificadores y fechas se carguen con su tipo real. |

---

## 4. Arquitectura

![Arquitectura de ReproStage](docs/img/arquitectura.svg)

La aplicación (los scripts ejecutados con `mongosh`) se conecta con una **cadena que lista los tres nodos y el nombre del replica set**. El driver descubre cuál es el primario, le envía las escrituras y, si el primario cambia, sigue al nuevo sin que la aplicación se entere.

| Nodo | Puerto | Rol | Datos | Función |
|---|---|---|---|---|
| Nodo 1 | 28017 | Primario (prioridad 2) | Sí | Recibe todas las escrituras |
| Nodo 2 | 28018 | Secundario (prioridad 1) | Sí | Copia las escrituras del primario y puede reemplazarlo |
| Nodo 3 | 28019 | Árbitro | No | No guarda datos: solo vota en las elecciones |

Los tres nodos se autentican entre sí con un archivo de clave compartida (`keyFile`) y todos requieren autorización.

Se usaron los puertos 28017 a 28019 y no los habituales (27017 en adelante) para no chocar con el servicio de MongoDB que Windows puede tener instalado en el puerto 27017.

**Cadena de conexión usada en todo el proyecto:**
```
mongodb://localhost:28017,localhost:28018,localhost:28019/?replicaSet=rsReproStage&authSource=admin
```

---

## 5. Puesta en marcha

Probado en Windows con PowerShell 5.1, MongoDB Server 9.0.2 y mongosh 2.14.3. Todos los comandos se ejecutan desde la raíz del repositorio, porque las rutas son relativas.

### 5.1 Estructura del repositorio
```
bd3-Repro-nosql/
├── README.md
├── .gitignore                 # excluye la clave y los datos de los nodos
├── config/
│   ├── mongod-n1.conf         # nodo 1 (puerto 28017)
│   ├── mongod-n2.conf         # nodo 2 (puerto 28018)
│   └── mongod-n3.conf         # nodo 3 (puerto 28019)
├── scripts/
│   ├── data/                  # un JSON de sembrado por colección
│   │   ├── clientes.json
│   │   ├── vehiculos.json
│   │   ├── intervenciones.json
│   │   └── telemetria.json
│   ├── cargar-datos.js        # crea las colecciones y carga los JSON
│   ├── consultas.js           # las 8 consultas de la Sección 6
│   ├── insercion-continua.js  # prueba de failover (Sección 7)
│   └── transaccion.js         # escenarios de éxito y fallo (Sección 8)
└── docs/img/                  # capturas y diagrama de arquitectura
```

### 5.2 Requisitos
- Windows 10 u 11 con PowerShell.
- MongoDB Server 9.0 (`mongod`) y MongoDB Shell (`mongosh`).
- Git.

### 5.3 Clonar y preparar
```powershell
git clone https://github.com/Juani-321/bd3-Repro-nosql.git
cd bd3-Repro-nosql

# mongod no suele estar en el PATH: se agrega solo para esta ventana
$env:Path += ";C:\Program Files\MongoDB\Server\9.0\bin"

# Carpetas de datos de los 3 nodos (no se versionan)
mkdir nodos\n1, nodos\n2, nodos\n3 -Force | Out-Null
```

### 5.4 Crear el archivo de clave (keyFile)
Es un secreto compartido entre los nodos. **No se sube al repositorio**: queda en `nodos\repro.key`, que está en el `.gitignore`.
```powershell
$bytes = New-Object byte[] 48
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
[Convert]::ToBase64String($bytes) | Out-File -Encoding ascii -NoNewline nodos\repro.key
(Get-Content nodos\repro.key).Length   # debe mostrar 64
```

### 5.5 Levantar los tres nodos
Se abre una ventana por nodo con sus registros. Cerrar una ventana equivale a apagar ese nodo.
```powershell
Start-Process mongod -ArgumentList "--config","config\mongod-n1.conf" -WorkingDirectory (Get-Location)
Start-Process mongod -ArgumentList "--config","config\mongod-n2.conf" -WorkingDirectory (Get-Location)
Start-Process mongod -ArgumentList "--config","config\mongod-n3.conf" -WorkingDirectory (Get-Location)

# Esperar unos segundos: deben aparecer los tres puertos en LISTENING
netstat -ano | findstr "LISTENING" | findstr "28017 28018 28019"
```

### 5.6 Formar el replica set
```powershell
mongosh --port 28017
```
Dentro de `mongosh` (aún no hay usuarios, y MongoDB permite esta operación desde la propia máquina):
```js
rs.initiate({
  _id: "rsReproStage",
  members: [
    { _id: 0, host: "localhost:28017", priority: 2 },
    { _id: 1, host: "localhost:28018", priority: 1 },
    { _id: 2, host: "localhost:28019", arbiterOnly: true }
  ]
})
```
Después de unos 15 segundos, el estado debe mostrar un `PRIMARY`, un `SECONDARY` y un `ARBITER`:
```js
rs.status().members.map(m => ({ nombre: m.name, estado: m.stateStr }))
```

![Estado inicial del replica set](docs/img/01-replica-set-estado.png)

*Qué muestra:* los tres nodos con su rol. *Qué demuestra:* el replica set quedó formado con un primario (28017), un secundario (28018) y un árbitro (28019).

### 5.7 Crear los usuarios
En la misma sesión de `mongosh`, **ejecutando una línea por vez**. Las contraseñas se piden por pantalla con `passwordPrompt()`, por eso no quedan escritas en ningún archivo. Deben ser distintas entre sí.
```js
use admin
db.createUser({ user: "adminRepro", pwd: passwordPrompt(), roles: [ { role: "root", db: "admin" } ] })
db.auth("adminRepro", passwordPrompt())
db.createUser({ user: "usuarioTaller", pwd: passwordPrompt(), roles: [ { role: "readWrite", db: "ReproStage" } ] })
exit
```

### 5.8 Cargar los datos de prueba
Con el **usuario de aplicación** y contra el replica set completo:
```powershell
mongosh "mongodb://localhost:28017,localhost:28018,localhost:28019/?replicaSet=rsReproStage&authSource=admin" -u usuarioTaller -p --file scripts\cargar-datos.js
```
Resultado esperado:
```
clientes: 10 documentos insertados
vehiculos: 10 documentos insertados
intervenciones: 12 documentos insertados
telemetria: 30 documentos insertados
Índices creados. Carga finalizada.
```

![Carga de datos](docs/img/05-carga-de-datos.png)

*Qué muestra:* la ejecución de `cargar-datos.js` y una verificación posterior. *Qué demuestra:* las cuatro colecciones se cargaron, `telemetria` es una colección de series temporales (`timeField` y `metaField`) y los identificadores y fechas quedaron con su tipo real (`ObjectId` e `ISODate`).

El script borra y vuelve a crear las colecciones, por lo que **se puede ejecutar de nuevo en cualquier momento** para volver al estado inicial.

### 5.9 Ejecutar el resto
- Consultas (Sección 6): `scripts\consultas.js`
- Failover (Sección 7): `scripts\insercion-continua.js`
- Transacción (Sección 8): `scripts\transaccion.js`

Todos se ejecutan con `-u usuarioTaller`, igual que la carga de datos.

---

## 6. Consultas MQL

Las ocho consultas están en `scripts/consultas.js`, comentadas. Se ejecutaron con el **usuario de aplicación** contra el replica set. En las capturas de L2, L4 y L5 el resultado completo no entra en pantalla: se ve el inicio del resultado, y se indica cuántos documentos devuelve en total.

### Lecturas

**L1. Coincidencia exacta**
```js
db.vehiculos.find({ marca: "Volkswagen" })
```
*Problema de negocio:* segmentar la cartera de clientes por marca para ofrecer repuestos y kits específicos.
*Resultado:* 2 vehículos, el Gol Trend (con GNC) y el Vento (con turbo y audio).

![L1](docs/img/06-L1.png)

*Qué muestra:* los dos Volkswagen. *Qué demuestra:* el filtro por igualdad y, de paso, dos documentos de la misma colección con estructuras distintas.

**L2. Operadores de comparación sobre un número y una fecha**
```js
db.intervenciones.find({
  costo_total: { $gt: 200000 },
  fecha: { $gte: ISODate("2026-09-01T00:00:00Z") }
})
```
*Problema de negocio:* identificar los trabajos de alto valor (más de $200.000) desde el 1 de septiembre para el cierre de facturación.
*Resultado:* 4 intervenciones (Cruze, Vento, Hilux y Ranger).

![L2](docs/img/07-L2.png)

*Qué muestra:* el título de la consulta y las primeras intervenciones que cumplen el filtro. *Qué demuestra:* `$gt` sobre un número y `$gte` sobre una fecha real (`ISODate`).

**L3. Propiedades anidadas con notación de punto**
```js
db.vehiculos.find({ "estado_actual.nivel_stage": 2 })
```
*Problema de negocio:* encontrar los autos que hoy están en Stage 2 para ofrecerles el paso a Stage 3.
*Resultado:* 2 vehículos, el Cruze y la Ranger.

![L3](docs/img/08-L3.png)

*Qué muestra:* los dos vehículos con `nivel_stage: 2`. *Qué demuestra:* la consulta sobre un campo dentro de un subdocumento.

**L4. Proyección que excluye `_id`**
```js
db.vehiculos.find(
  {},
  { _id: 0, dominio: 1, marca: 1, modelo: 1, "propietario.nombre": 1 }
)
```
*Problema de negocio:* armar el tablero de recepción con patente, marca, modelo y dueño, sin datos internos.
*Resultado:* 10 vehículos, cada uno con solo esos cuatro datos.

![L4](docs/img/09-L4.png)

*Qué muestra:* el comando y los primeros vehículos del listado. *Qué demuestra:* la proyección con `_id: 0` explícito y la inclusión de un campo anidado.

**L5. Elementos de una lista con `$elemMatch`**
```js
db.intervenciones.find({
  modificaciones: { $elemMatch: { componente: "ECU", accion: "Flasheo", detalle: /^Stage 2/ } }
})
```
*Problema de negocio:* auditar los trabajos donde se flasheó la ECU con un mapa Stage 2.
*Resultado:* 2 intervenciones (Cruze y Ranger).

![L5](docs/img/10-L5.png)

*Qué muestra:* el comando y las intervenciones que cumplen. *Qué demuestra:* `$elemMatch` obliga a que las tres condiciones se cumplan **en el mismo elemento** del arreglo `modificaciones`. Sin él, podrían cumplirse en elementos distintos.

### Escrituras

**E1. `$set`: modifica campos existentes y agrega uno nuevo**
```js
db.vehiculos.updateOne(
  { dominio: "AF444DD" },
  { $set: { "estado_actual.nivel_stage": 1, "estado_actual.potencia_estimada_hp": 90, proxima_revision_km: 5000 } }
)
```
*Problema de negocio:* el Renault Clio terminó su Stage 1: se actualiza su estado y se agrega la próxima revisión.

![E1](docs/img/11-E1.png)

*Qué muestra:* el documento antes (stage 0, 75 hp, sin `proxima_revision_km`), el resultado (`matchedCount: 1`, `modifiedCount: 1`) y el documento después (stage 1, 90 hp, `proxima_revision_km: 5000`). *Qué demuestra:* `$set` modifica campos existentes y agrega una propiedad que no existía.

**E2. `$inc`: actualización atómica de un contador**
```js
db.clientes.updateOne(
  { nombre: "Diego Salvatierra" },
  { $inc: { repros_realizadas: 1 } }
)
```
*Problema de negocio:* sumar una reprogramación al contador del cliente dueño del Clio (programa de fidelidad).

![E2](docs/img/12-E2.png)

*Qué muestra:* `repros_realizadas` pasa de 0 a 1. *Qué demuestra:* `$inc` incrementa en el servidor, de forma atómica, sin leer antes el valor: dos incrementos simultáneos no se pisan.

**E3. Eliminación segura con filtro estricto**
```js
const filtroCanceladas = { estado: "Cancelada", costo_total: 0 };
db.intervenciones.countDocuments(filtroCanceladas)   // se verifica primero: 1
db.intervenciones.deleteMany(filtroCanceladas)
db.intervenciones.countDocuments(filtroCanceladas)   // después: 0
```
*Problema de negocio:* depurar las intervenciones que el cliente canceló antes de ingresar y no tuvieron costo.

![E3](docs/img/13-E3.png)

*Qué muestra:* el conteo previo (1), `deletedCount: 1` y el conteo final (0). *Qué demuestra:* antes de borrar se contó con el **mismo filtro**, y el filtro es estricto (dos condiciones), así que solo se elimina lo previsto.

---

## 7. Bitácora del failover

**Objetivo:** demostrar que, si el nodo primario se cae mientras la aplicación escribe, el secundario pasa a ser el nuevo primario y las inserciones continúan.

**Cómo se hizo**
1. `scripts/insercion-continua.js` inserta una lectura de telemetría por segundo (120 en total), conectado con la cadena del replica set completo, e imprime en cada vuelta cuál es el primario actual. Las escrituras usan `w: 1` (ver nota al final).
2. Mientras corría, se mató el proceso del primario de forma abrupta:
```powershell
$n1 = Get-CimInstance Win32_Process -Filter "Name='mongod.exe'" | Where-Object { $_.CommandLine -like "*mongod-n1.conf*" }
Stop-Process -Id $n1.ProcessId -Force
```
`-Force` simula una caída real. Un `Ctrl+C` haría un apagado ordenado, en el que el primario cede su lugar antes de irse.

3. Para ver el estado de cada nodo se usó esta función, que consulta nodo por nodo (el `rs.status()` falla en Windows en español cuando un nodo está caído, por un problema de codificación de texto en el mensaje de error):
```powershell
function Estado {
  foreach ($p in 28017,28018,28019) {
    $r = mongosh --port $p --quiet --eval "const h=db.hello(); print(h.isWritablePrimary ? 'PRIMARY' : h.secondary ? 'SECONDARY' : h.arbiterOnly ? 'ARBITER' : 'OTRO')" 2>&1
    if ($LASTEXITCODE -ne 0) { $r = 'NO DISPONIBLE (caido)' }
    "localhost:$p  $r"
  }
}
```

### Paso 1. Estado inicial
![Estado inicial](docs/img/14-failover-1-estado-inicial.png)

*Qué muestra:* 28017 `PRIMARY`, 28018 `SECONDARY`, 28019 `ARBITER`. *Qué demuestra:* el punto de partida, con los tres nodos sanos.

### Paso 2. Inserción continua antes de la caída
![Inserción antes de la caída](docs/img/15-failover-2-insercion-antes.webp)

*Qué muestra:* una línea por segundo con `OK` y `primario actual: localhost:28017`. *Qué demuestra:* la aplicación escribe con normalidad en el primario original.

### Paso 3. La caída y la elección
![Caída y elección](docs/img/16-failover-3-caida-eleccion.png)

*Qué muestra, línea por línea:*
- Hasta las 20:24:57 (inserciones 1 a 21), `OK` contra el 28017.
- De las 20:24:58 a las 20:25:07 (inserciones 22 a 25), cuatro `ERROR ... ECONNREFUSED` contra el 28017: el nodo cayó.
- A las 20:25:10 (inserción 26) vuelve el `OK`, ahora con `primario actual: localhost:28018`, y las inserciones continúan.

*Qué demuestra:* entre la caída y la recuperación pasaron unos 12 segundos sin poder escribir, y después el secundario pasó a ser el nuevo primario **sin intervención humana**. Las 4 inserciones que fallaron durante la elección **no se guardaron**: el script no las reintenta y sigue con la siguiente.

### Paso 4. Nuevo primario
![Nuevo primario](docs/img/17-failover-4-nuevo-primario.png)

*Qué muestra:* 28017 `NO DISPONIBLE`, 28018 `PRIMARY`, 28019 `ARBITER`. *Qué demuestra:* el 28018 es ahora el primario y el árbitro sigue presente.

### Paso 5. Reincorporación del nodo caído
Se volvió a levantar el nodo 1 con el mismo comando de la Sección 5.5.

![Reincorporación](docs/img/18-failover-5-reincorporacion.png)

*Qué muestra:* los tres nodos como al principio, con el 28017 de nuevo `PRIMARY`. *Qué demuestra:* el nodo caído se reincorporó, se puso al día con lo que se escribió mientras estaba caído y, como tiene prioridad 2, recuperó el rol de primario.

### Cómo se elige un nuevo primario
- Los nodos se envían **latidos** cada pocos segundos. Si un secundario no recibe latidos del primario durante unos **10 segundos** (`electionTimeoutMillis`), lo da por caído.
- El secundario se **postula** a sí mismo y pide votos. Para ganar necesita la **mayoría de los votos del conjunto**: 2 de 3.
- Vota él mismo y vota el **árbitro**. El árbitro **no se postula ni guarda datos: solo vota**, y por eso hace que haya un desempate.
- Con el voto del árbitro, el secundario alcanza 2 de 3 y se convierte en primario. El driver de la aplicación detecta el cambio y envía las escrituras al nuevo primario.

### Nota sobre `w: 1`
Con un árbitro, mientras el primario original está caído **queda un solo nodo con datos**. Una escritura con `w: "majority"` necesita que la confirme la mayoría de los nodos *con datos*, y eso no es posible en ese estado. Por eso el script de inserción usa `w: 1`, y la transacción de la Sección 8 (que sí usa `majority`) se ejecuta con los tres nodos funcionando.

**¿Qué pasaría si, además del primario, se cae el árbitro?** Quedaría un solo nodo de tres, sin mayoría para ser elegido primario: pasaría a ser secundario y el sistema dejaría de aceptar escrituras hasta recuperar al menos otro nodo.

---

## 8. Transacción ACID

**Proceso crítico elegido:** registrar una reprogramación. Involucra tres documentos de tres colecciones, y si queda a medias la base se vuelve inconsistente:
1. Crear la **intervención** (`intervenciones`).
2. Actualizar el **estado actual del vehículo**: stage y potencia (`vehiculos`).
3. Sumar 1 al **contador de reprogramaciones del cliente** (`clientes`).

**Regla de negocio:** la potencia estimada no puede superar los **400 hp** (límite de homologación del taller). Se verifica **después** de las tres escrituras, es decir, a mitad del proceso.

El script es `scripts/transaccion.js`. Se ejecuta con el usuario de aplicación y cada escenario por separado:
```powershell
$env:ESCENARIO = "exito"   # o "fallo"
mongosh "mongodb://localhost:28017,localhost:28018,localhost:28019/?replicaSet=rsReproStage&authSource=admin" -u usuarioTaller -p --file scripts\transaccion.js
```

**Fragmento central del script** (el archivo completo está comentado):
```js
const sesion = db.getMongo().startSession();
// Todas las operaciones van por la base DE LA SESIÓN.
const bd = sesion.getDatabase("ReproStage");
try {
  sesion.startTransaction({ readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } });

  bd.intervenciones.insertOne({ /* ... la nueva intervención ... */ });          // 1
  bd.vehiculos.updateOne({ _id: vehiculo._id },
    { $set: { "estado_actual.nivel_stage": 1, "estado_actual.potencia_estimada_hp": nuevaPotencia } }); // 2
  bd.clientes.updateOne({ _id: vehiculo.propietario.cliente_id },
    { $inc: { repros_realizadas: 1 } });                                           // 3

  const despues = bd.vehiculos.findOne({ _id: vehiculo._id });
  if (despues.estado_actual.potencia_estimada_hp > 400) throw new Error("Regla violada");

  sesion.commitTransaction();
} catch (e) {
  sesion.abortTransaction();
} finally {
  sesion.endSession();
}
```

> **Detalle clave:** todas las operaciones usan `bd` (la base de la sesión) y no `db`. Una operación hecha con `db` queda **fuera** de la transacción: se guardaría aunque después se ejecute `abortTransaction()`.

### Escenario de éxito (105 hp, dentro del límite)
![Transacción exitosa](docs/img/19-transaccion-exito.png)

*Qué muestra:*
- **Antes:** Gol Trend en stage 0 con 92 hp, contador de Hernán Bustos en 0, 1 intervención del vehículo.
- Durante la transacción: la sesión ve 105 hp, pero **desde afuera todavía se ven 92 hp**.
- `commitTransaction()`.
- **Después:** stage 1 con 105 hp, contador en 1 y 2 intervenciones.

*Qué demuestra:* los tres cambios se confirmaron juntos.

### Escenario de fallo provocado (450 hp, viola la regla)
![Transacción abortada](docs/img/20-transaccion-fallo.png)

*Qué muestra:*
- **Antes:** stage 1 con 105 hp, contador en 1, 2 intervenciones.
- Durante la transacción: la sesión ve 450 hp, pero desde afuera siguen los 105 hp.
- `ERROR: Regla violada: 450 hp supera el límite de 400 hp`, seguido de `abortTransaction()`.
- **Después:** idéntico al antes (105 hp, contador en 1, 2 intervenciones).

*Qué demuestra:* aunque las tres escrituras ya se habían hecho dentro de la transacción, `abortTransaction()` las descartó todas y la base quedó intacta.

### Las propiedades ACID en este proceso
- **Atomicidad:** las tres escrituras se confirman juntas o ninguna queda. El escenario de fallo lo demuestra.
- **Consistencia:** se respeta la regla de negocio de los 400 hp: un estado inválido nunca llega a quedar guardado.
- **Aislamiento:** mientras la transacción está abierta, el resto de las operaciones sigue viendo los datos anteriores (la línea "dentro de la transacción" contra "vista desde afuera").
- **Durabilidad:** se confirma con `w: "majority"`: el cambio queda replicado en la mayoría de los nodos con datos antes de darse por confirmado.

### ¿Por qué la transacción necesita un replica set?
Para poder deshacer o confirmar varias operaciones, MongoDB se apoya en el registro de operaciones (oplog) y en la mayoría de nodos del replica set para la durabilidad. Un servidor suelto (standalone) no ofrece transacciones de varios documentos.

---

## 9. Reporte de seguridad

### Configuración
En los tres archivos `config/mongod-n*.conf` se habilita la autorización obligatoria y la autenticación interna entre nodos:
```yaml
net:
  bindIp: 127.0.0.1               # solo acepta conexiones desde la propia máquina
security:
  authorization: enabled          # autorización obligatoria
  keyFile: nodos/repro.key        # clave compartida entre los nodos (no se versiona)
```
`keyFile` no sirve para los usuarios de la aplicación: es la contraseña con la que **los nodos se reconocen entre sí** (sin ella, un replica set con autorización no puede formarse). Se generó con 48 bytes aleatorios codificados en base64 y no está en el repositorio.

### Roles creados
| Usuario | Rol | Alcance | Para qué se usa |
|---|---|---|---|
| `adminRepro` | `root` | base `admin` (toda la instancia) | Administración: crear usuarios y ver el estado del replica set. **No se usa para consultas ni transacciones.** |
| `usuarioTaller` | `readWrite` | solo la base `ReproStage` | Todo lo que hace la "aplicación": carga de datos, consultas, inserción continua y transacciones |

![Usuarios y roles](docs/img/02-usuarios-y-roles.png)

*Qué muestra:* los dos usuarios con sus roles. *Qué demuestra:* el administrador tiene `root` en `admin` y el usuario de aplicación tiene `readWrite` únicamente sobre `ReproStage`.

### Prueba de acceso anónimo rechazado
Una conexión sin usuario ni contraseña intenta leer datos:
```powershell
mongosh --port 28017 --quiet --eval "db.getSiblingDB('ReproStage').vehiculos.find().toArray()"
```
![Acceso anónimo rechazado](docs/img/03-acceso-anonimo-rechazado.png)

*Qué muestra:* el error `Command find requires authentication`. *Qué demuestra:* sin credenciales la base **no devuelve ningún dato**.

### Prueba de mínimo privilegio
El usuario de aplicación intenta acceder a la administración:
```powershell
mongosh "mongodb://localhost:28017/?authSource=admin" -u usuarioTaller -p --quiet --eval "db.getSiblingDB('admin').system.users.find().toArray()"
```
![Mínimo privilegio](docs/img/04-minimo-privilegio.png)

*Qué muestra:* se autentica correctamente, pero recibe `not authorized on admin`. *Qué demuestra:* aunque alguien consiga las credenciales de la aplicación, **no puede leer usuarios, crear cuentas ni tocar otras bases**. Para eso existe el usuario administrador separado, con una contraseña distinta.

### Por qué esta configuración ya no es vulnerable
Los ataques masivos contra MongoDB (desde 2017) aprovecharon servidores instalados con la configuración por defecto de versiones antiguas: **sin autenticación y accesibles desde internet**. Los atacantes se conectaban sin credenciales, copiaban o borraban los datos y exigían un rescate.

Esta configuración corta ese camino en tres puntos:
1. **`authorization: enabled`:** toda operación requiere un usuario válido. La prueba de acceso anónimo lo demuestra.
2. **`bindIp: 127.0.0.1`:** los nodos solo aceptan conexiones locales, no están expuestos a la red.
3. **Mínimo privilegio:** la aplicación usa una cuenta que solo puede leer y escribir en su base. Si esa cuenta se compromete, el daño queda limitado.

---

## 10. Conclusiones

### Qué se aprendió
- **El modelado parte de las consultas, no de las entidades.** Anidar o referenciar depende de cómo se leen los datos, de cuánto crecen y de cuán seguido cambian. La referencia extendida del propietario y el arreglo de tareas anidado salieron de preguntarse qué muestra cada pantalla.
- **Un replica set tolera fallos, pero no es instantáneo.** Se vieron unos 12 segundos sin escrituras y 4 inserciones perdidas durante la elección. Una aplicación real tiene que reintentar las escrituras fallidas.
- **El árbitro vota pero no guarda datos.** Esto tiene un costo: con el primario caído queda un solo nodo con datos y las escrituras con `w: "majority"` no se pueden confirmar.
- **Una transacción es todo o nada, pero hay que usarla bien.** Todas las operaciones tienen que pasar por la sesión; una sola hecha con `db` queda fuera.
- **La seguridad se diseña desde el principio:** autorización activada, nodos autenticados entre sí, y una cuenta de aplicación separada de la de administración.

### Qué se mejoraría en una próxima versión
1. **Reemplazar el árbitro por un tercer nodo con datos.** Con tres nodos que guardan datos, se podrían confirmar escrituras con `w: "majority"` aun con un nodo caído.
2. **Reintentos en el script de inserción,** para no perder las escrituras que fallan durante una elección.
3. **Cifrar las conexiones con TLS.** El `keyFile` autentica a los nodos, pero no cifra el tráfico.
4. **Validación de esquema (`$jsonSchema`)** para que la base rechace por sí misma documentos con tipos incorrectos.
5. **Roles más finos:** por ejemplo, un usuario de solo lectura para reportes y otro para el registro de telemetría.
6. **Consultas de agregación sobre la telemetría** (picos y promedios por intervención) y un script que levante todo el entorno con un solo comando.
7. **Mantener el contador `repros_realizadas` solo dentro de una transacción.** En la Escritura 2 se actualiza de forma independiente para demostrar `$inc`, pero en una aplicación real debería actualizarse únicamente a través del proceso transaccional de la Sección 8.
