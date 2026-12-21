// Para las pruebas con `node --test`: los módulos de src/lib se importan sin extensión
// ("./plans"), como los resuelve Next. Si Node no encuentra el archivo, prueba con ".ts".
// Se registra desde la prueba que lo necesita (module.register); no es una prueba.
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(`${specifier}.ts`, context);
    throw err;
  }
}
