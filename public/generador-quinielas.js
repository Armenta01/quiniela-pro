(() => {
    "use strict";

    const formatos = {
        "9x16": [1080, 1920],
        "4x5": [1080, 1350],
        "1x1": [1080, 1080]
    };

    const $ = id => document.getElementById(id);

    let solicitud = 0;
    let imagenLista = null;

    // ==========================================
    // CONTROL DE LA VENTANA
    // ==========================================

    function formatoElegido() {
        return document.querySelector(
            'input[name="formatoGeneradorQuiniela"]:checked'
        ).value;
    }

    function reiniciarVista() {

        solicitud++;
        imagenLista = null;

        $("canvasGeneradorQuiniela").hidden = true;
        $("btnDescargarImagenQuiniela").disabled = true;
        $("btnVistaPreviaQuiniela").disabled = false;

        $("estadoGeneradorQuiniela").textContent =
            "Selecciona un formato y genera la vista previa.";

    }

    window.abrirGeneradorQuiniela = function () {

        const semana = $("jornada").value;

        if (!semana) return;

        const modal = $("modalGeneradorQuiniela");

        modal.dataset.semana = semana;

        $("semanaGeneradorQuiniela").textContent =
            "Semana " + semana;

        reiniciarVista();

        if (!modal.open) modal.showModal();

        if (window.lucide) lucide.createIcons();

    };

    window.cerrarGeneradorQuiniela = function () {
        $("modalGeneradorQuiniela").close();
    };

    $("modalGeneradorQuiniela")
        .addEventListener("close", reiniciarVista);

    document.querySelectorAll(
        'input[name="formatoGeneradorQuiniela"]'
    ).forEach(radio =>
        radio.addEventListener("change", reiniciarVista)
    );

    // ==========================================
    // CONSULTAS AL SERVIDOR
    // ==========================================

    async function consultar(url) {

        const r = await fetch(url, {
            cache: "no-store"
        });

        if (!r.ok) {
            throw new Error("No se pudo consultar " + url);
        }

        return r.json();

    }

    // ==========================================
    // CARGAR IMÁGENES
    // ==========================================

    function cargarImagen(src) {

        return new Promise((resolve, reject) => {

            const img = new Image();

            const timer = setTimeout(() => {
                reject(new Error("Tiempo de carga agotado"));
            }, 12000);

            img.onload = () => {
                clearTimeout(timer);
                resolve(img);
            };

            img.onerror = () => {
                clearTimeout(timer);
                reject(new Error("No se pudo cargar " + src));
            };

            img.src = src;

        });

    }

    // ==========================================
    // CARGAR ESCUDOS DE LOS EQUIPOS
    // ==========================================

    async function cargarEscudo(url, nombre) {

        if (!url) {
            throw new Error("Falta el escudo de " + nombre);
        }

        const absoluta = new URL(url, location.href).href;

        try {

            const r = await fetch(absoluta, {
                signal: AbortSignal.timeout(8000)
            });

            if (!r.ok) throw new Error("Error de imagen");

            const blob = await r.blob();

            if (!blob.type.startsWith("image/")) {
                throw new Error("Imagen inválida");
            }

            const src = URL.createObjectURL(blob);

            try {
                return await cargarImagen(src);
            } finally {
                URL.revokeObjectURL(src);
            }

        } catch {

            // Reutilizar el proxy del administrador.

            let timer;

            try {

                const data = await Promise.race([

                    logoComoDataURL(absoluta),

                    new Promise((_, reject) => {
                        timer = setTimeout(() => {
                            reject(new Error("Tiempo agotado"));
                        }, 12000);
                    })

                ]);

                if (!data) {
                    throw new Error("Imagen no disponible");
                }

                return await cargarImagen(data);

            } catch {

                throw new Error(
                    "No se pudo cargar el escudo de " + nombre
                );

            } finally {

                clearTimeout(timer);

            }

        }

    }

    // ==========================================
    // HERRAMIENTAS DE DISEÑO
    // ==========================================

    function centrarImagen(ctx, img, x, y, w, h) {

        const escala = Math.min(
            w / img.naturalWidth,
            h / img.naturalHeight
        );

        const ancho = img.naturalWidth * escala;
        const alto = img.naturalHeight * escala;

        ctx.drawImage(
            img,
            x + (w - ancho) / 2,
            y + (h - alto) / 2,
            ancho,
            alto
        );

    }

    function texto(ctx, valor, x, y, maxWidth, tam, color) {

        ctx.fillStyle = color;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        do {

            ctx.font = "900 " + tam + "px Arial";

            if (
                ctx.measureText(valor).width <= maxWidth ||
                tam <= 10
            ) break;

            tam--;

        } while (true);

        ctx.fillText(valor, x, y, maxWidth);

    }

    function rect(ctx, x, y, w, h, radio, color) {

        ctx.beginPath();
        ctx.roundRect(x, y, w, h, radio);
        ctx.fillStyle = color;
        ctx.fill();

    }

    // ==========================================
    // FECHA Y HORA DE MÉXICO
    // ==========================================

    function fechaMexicana(valor) {

        const fecha = new Date(valor);

        if (!valor || Number.isNaN(fecha.getTime())) {

            throw new Error(
                "La semana no tiene fecha de cierre válida."
            );

        }

        const zona = "America/Mexico_City";

        const dia = new Intl.DateTimeFormat("es-MX", {
            weekday: "short",
            day: "numeric",
            month: "short",
            timeZone: zona
        }).format(fecha);

        const hora = new Intl.DateTimeFormat("es-MX", {
            hour: "numeric",
            minute: "2-digit",
            hour12: true,
            timeZone: zona
        }).format(fecha);

        return (dia + " · " + hora).toUpperCase();

    }

    function dibujarVS(ctx, x, y, tam = 40) {

    ctx.save();

    ctx.font = 'italic 900 ' + tam + 'px "Arial Black", Arial, sans-serif';

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";

    const dorado = ctx.createLinearGradient(
        x, y - tam / 2,
        x, y + tam / 2
    );

    dorado.addColorStop(0, "#fff4b0");
    dorado.addColorStop(0.45, "#ffd54a");
    dorado.addColorStop(1, "#c58a15");

    ctx.shadowColor = "rgba(0,0,0,.65)";
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 3;

    ctx.strokeStyle = "#07182e";
    ctx.lineWidth = 5;

    ctx.strokeText("VS", x, y);

    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    ctx.fillStyle = dorado;
    ctx.fillText("VS", x, y);

    ctx.restore();

}

    // ==========================================
    // DISEÑO ORIGINAL DE HISTORIAS 9:16
    // ==========================================

    function pintarHistoria(
        ctx, plantilla, escudos, semana, cierre, precio
    ) {

        ctx.save();

        // Coordenadas relativas al boceto original.

        ctx.scale(
            ctx.canvas.width / 941,
            ctx.canvas.height / 1672
        );

        ctx.drawImage(plantilla, 0, 0, 941, 1672);

        // Número de semana.

     // ==============================
// SEMANA DEPORTIVA PREMIUM
// ==============================

ctx.save();

ctx.textAlign = "center";
ctx.textBaseline = "middle";

// SEMANA EN PLATA METÁLICA

ctx.font = 'italic 900 38px Impact, "Arial Black", sans-serif';

const plataSemana = ctx.createLinearGradient(
    0, 24,
    0, 62
);

plataSemana.addColorStop(0, "#ffffff");
plataSemana.addColorStop(0.5, "#e2e8f0");
plataSemana.addColorStop(1, "#8495ad");

ctx.fillStyle = plataSemana;

ctx.fillText("SEMANA", 365, 43);

// NÚMERO EN DORADO METÁLICO

const doradoSemana = ctx.createLinearGradient(
    0, 65,
    0, 145
);

doradoSemana.addColorStop(0, "#fff4b0");
doradoSemana.addColorStop(0.45, "#ffd54a");
doradoSemana.addColorStop(1, "#c58a15");

ctx.font = 'italic 900 95px "Arial Black", Arial, sans-serif';

ctx.fillStyle = doradoSemana;

ctx.shadowColor = "rgba(0,0,0,.5)";
ctx.shadowBlur = 12;
ctx.shadowOffsetY = 4;

ctx.fillText(semana, 365, 105);

ctx.restore();

        // Fecha de cierre.

        // ==============================
// CIERRE DE REGISTROS PREMIUM
// ==============================

const [diaCierre, horaCierre = ""] =
    cierre.split(" · ");

// Fondo gris metálico

const grisCierre = ctx.createLinearGradient(
    184, 0,
    405, 148
);

grisCierre.addColorStop(0, "#e2e8f0");
grisCierre.addColorStop(1, "#a8b4c4");

ctx.fillStyle = grisCierre;

ctx.fillRect(184, 0, 221, 148);

// Encabezado

texto(
    ctx,
    "CIERRE DE REGISTROS",
    294, 26,
    207, 17,
    "#334155"
);

// Fecha

texto(
    ctx,
    diaCierre,
    294, 60,
    200, 25,
    "#08182e"
);

// Fondo de la hora

rect(
    ctx,
    196, 83,
    197, 50,
    12,
    "#08182e"
);

// Hora en dorado

texto(
    ctx,
    horaCierre,
    294, 108,
    179, 31,
    "#f5c451"
);

        // El precio de $50 ya aparece en el boceto.
        // Si cambia, se actualiza automáticamente.

        if (precio !== 50) {

            rect(
                ctx,
                555, 203,
                150, 74,
                10,
                "#061a36"
            );

            texto(
                ctx,
                "$" + precio,
                630, 240,
                145, 63,
                "#ffdf00"
            );

        }

        // Colocar los 18 escudos.

        escudos.forEach((par, i) => {

            const y = 369 + i * 99.5;

            // Equipo local.

            centrarImagen(
                ctx,
                par[0],
                38, y - 43,
                90, 86
            );

            // Equipo visitante.

            centrarImagen(
                ctx,
                par[1],
                402, y - 43,
                84, 86
            );

        });

        ctx.restore();

    }

    // ==========================================
    // DISEÑO DE PUBLICACIONES 4:5 Y 1:1
    // ==========================================

    function pintarPublicacion(
    ctx,
    fondo,
    plantilla,
    logo,
    escudos,
    semana,
    cierre,
    precio,
    personaje
) {

    const W = ctx.canvas.width;
    const H = ctx.canvas.height;

    // ==============================
    // FONDO DEL ESTADIO
    // ==============================

    const escala = Math.max(
        W / fondo.naturalWidth,
        H / fondo.naturalHeight
    );

    const w = fondo.naturalWidth * escala;
    const h = fondo.naturalHeight * escala;

    ctx.drawImage(
        fondo,
        (W - w) / 2,
        (H - h) / 2,
        w,
        h
    );

    ctx.fillStyle = "rgba(3,15,35,.15)";
    ctx.fillRect(0, 0, W, H);

    // ==============================
    // LOGO Y SEMANA
    // ==============================

    centrarImagen(
        ctx,
        logo,
        30, 25,
        115, 115
    );

    texto(
        ctx,
        "SEMANA " + semana,
        365,
        85,
        390,
        60,
        "#ffdc25"
    );

    // ==============================
    // COSTO Y CIERRE ORIGINAL
    // ==============================

    const sx = plantilla.naturalWidth / 941;
    const sy = plantilla.naturalHeight / 1672;

    ctx.save();

    ctx.translate(W - (405 * 1.08), 22);
    ctx.scale(1.08, 1.08);

    ctx.beginPath();
    ctx.roundRect(0, 0, 405, 148, [20, 0, 0, 20]);
    ctx.clip();

    // Extraer el diseño de la plantilla original

    ctx.drawImage(
        plantilla,
        536 * sx,
        192 * sy,
        405 * sx,
        148 * sy,
        0,
        0,
        405,
        148
    );

    // Actualizar precio si cambia

    if (precio !== 50) {

        rect(
            ctx,
            19, 11,
            150, 74,
            10,
            "#061a36"
        );

        texto(
            ctx,
            "$" + precio,
            94,
            48,
            145,
            63,
            "#ffdf00"
        );

    }

    // Fecha de cierre automática

    texto(
        ctx,
        cierre,
        294,
        114,
        195,
        19,
        "#101827"
    );

    ctx.restore();

    // ==============================
    // DISTRIBUCIÓN DE PARTIDOS
    // ==============================

    const inicio = 200;
    const fin = H - 145;

    const altoFila = (fin - inicio) / 9;

    // Cuadros de marcadores inclinados

    function cuadroMarcador(x, y) {

        ctx.save();

        ctx.translate(x, y);

        ctx.transform(
            1, 0,
            -0.40, 1,
            0, 0
        );

        rect(
            ctx,
            -44,
            -26,
            88,
            52,
            12,
            "#ffffff"
        );

        ctx.restore();

    }

    escudos.forEach((par, i) => {

        const centro =
            inicio + i * altoFila + altoFila / 2;

        const tam = Math.min(
            100,
            altoFila - 10
        );

        // Escudo local

        centrarImagen(
            ctx,
            par[0],
            113 - tam / 2,
            centro - tam / 2,
            tam,
            tam
        );

        // Marcador local

        cuadroMarcador(265, centro);

        // VS dorado

        // VS deportivo premium

dibujarVS(ctx, 362, centro, 42);

        // Marcador visitante

        cuadroMarcador(459, centro);

        // Escudo visitante

        centrarImagen(
            ctx,
            par[1],
            610 - tam / 2,
            centro - tam / 2,
            tam,
            tam
        );

    });

    // ==============================
    // PERSONAJE SIN FONDO
    // ==============================

    const escalaPersonaje = Math.min(
        350 / personaje.naturalWidth,
        (fin - inicio) / personaje.naturalHeight
    );

    const anchoPersonaje =
        personaje.naturalWidth * escalaPersonaje;

    const altoPersonaje =
        personaje.naturalHeight * escalaPersonaje;

    ctx.drawImage(
        personaje,
        W - anchoPersonaje - 15,
        fin - altoPersonaje,
        anchoPersonaje,
        altoPersonaje
    );

    // ==============================
    // REDES SOCIALES
    // ==============================

    rect(
        ctx,
        25,
        H - 132,
        W - 50,
        107,
        20,
        "rgba(7,24,46,.85)"
    );

    texto(
        ctx,
        "WHATSAPP: 453-133-6012 · 453-102-1052",
        540,
        H - 105,
        1000,
        27,
        "#ffffff"
    );

    texto(
        ctx,
        "Instagram: quinielaselinge · Facebook: Quinielas el Inge",
        540,
        H - 73,
        1000,
        25,
        "#ffffff"
    );

    texto(
        ctx,
        "quinielasinge.com",
        540,
        H - 41,
        1000,
        29,
        "#ffda22"
    );

}

    // ==========================================
    // GENERAR VISTA PREVIA
    // ==========================================

    window.generarVistaPreviaQuiniela = async function () {

        const actual = ++solicitud;

        const semana =
            $("modalGeneradorQuiniela").dataset.semana;

        const formato = formatoElegido();

        const estado = $("estadoGeneradorQuiniela");
        const canvas = $("canvasGeneradorQuiniela");

        imagenLista = null;

        canvas.hidden = true;

        $("btnVistaPreviaQuiniela").disabled = true;
        $("btnDescargarImagenQuiniela").disabled = true;

        estado.textContent =
            "Cargando los datos y escudos de la semana...";

        try {

            const j = encodeURIComponent(semana);

            const [
                partidos,
                limite,
                datosPrecio,
                plantilla
            ] = await Promise.all([

                consultar("/partidos?jornada=" + j),

                consultar("/limite?jornada=" + j),

                consultar("/promocion/precio?cantidad=1"),

                cargarImagen("/plantillas/quiniela-9x16.webp")

            ]);

            if (
                !Array.isArray(partidos) ||
                partidos.length !== 9
            ) {

                throw new Error(
                    "La plantilla necesita exactamente nueve partidos."
                );

            }

            if (
                limite.jornada != null &&
                String(limite.jornada) !== semana
            ) {

                throw new Error(
                    "Los datos de cierre corresponden a otra semana."
                );

            }

            const cierre = fechaMexicana(limite.limite);

            const precio = Number(datosPrecio.precio_unitario);

            if (!Number.isFinite(precio) || precio <= 0) {
                throw new Error("Precio no disponible.");
            }

            const escudos = await Promise.all(

                partidos.map(p => Promise.all([

                    cargarEscudo(p.logo_local, p.local),

                    cargarEscudo(p.logo_visitante, p.visitante)

                ]))

            );

            let fondo;
let logo;
let personaje;

            if (formato !== "9x16") {

              [fondo, logo, personaje] = await Promise.all([
    cargarImagen("/estadio2.png"),
    cargarImagen("/logo2.png"),
    cargarImagen("/personaje.png")
]);  

            }

            if (actual !== solicitud) return;

            const [ancho, alto] = formatos[formato];

            canvas.width = ancho;
            canvas.height = alto;

            const ctx = canvas.getContext("2d");

            if (formato === "9x16") {

                pintarHistoria(
                    ctx, plantilla, escudos,
                    semana, cierre, precio
                );

            } else {

                pintarPublicacion(ctx, fondo, plantilla, logo, escudos, semana, cierre, precio, personaje);

            }

            imagenLista = {
                semana,
                formato
            };

            canvas.hidden = false;

            $("btnDescargarImagenQuiniela").disabled = false;

            estado.textContent = limite.bloqueada

                ? "Vista previa lista. Atención: esta semana está cerrada."

                : "Vista previa lista (" + ancho + " × " + alto + " px).";

        } catch (error) {

            if (actual === solicitud) {
                estado.textContent = error.message;
            }

        } finally {

            if (actual === solicitud) {
                $("btnVistaPreviaQuiniela").disabled = false;
            }

        }

    };

    // ==========================================
    // DESCARGAR IMAGEN PNG
    // ==========================================

    window.descargarImagenQuiniela = function () {

        if (!imagenLista) return;

        const { semana, formato } = imagenLista;

        const canvas = $("canvasGeneradorQuiniela");

        canvas.toBlob(blob => {

            if (!blob) {

                $("estadoGeneradorQuiniela").textContent =
                    "No se pudo crear el PNG.";

                return;

            }

            const url = URL.createObjectURL(blob);

            const a = document.createElement("a");

            a.href = url;

            a.download =
                "Quinielas_El_Inge_Semana_" +
                semana + "_" + formato + ".png";

            document.body.appendChild(a);

            a.click();
            a.remove();

            setTimeout(() => URL.revokeObjectURL(url), 1000);

        }, "image/png");

    };

})();