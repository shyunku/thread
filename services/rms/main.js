const express = require("express");
const busboy = require("connect-busboy");
const app = express();
const fs = require("fs");
const cors = require("cors");
require("dotenv").config();

const defaultRouter = require("./src/routers/default");
const adminRouter = require("./src/routers/admin");

const __array__ = require("./src/modules/array");
const __console__ = require("./src/modules/console");

console.log(`
███╗   ███╗███████╗███╗   ███╗ ██████╗ ██████╗ ██╗ █████╗ ██╗      ██████╗ ███╗   ███╗███████╗
████╗ ████║██╔════╝████╗ ████║██╔═══██╗██╔══██╗██║██╔══██╗██║      ██╔══██╗████╗ ████║██╔════╝
██╔████╔██║█████╗  ██╔████╔██║██║   ██║██████╔╝██║███████║██║█████╗██████╔╝██╔████╔██║███████╗
██║╚██╔╝██║██╔══╝  ██║╚██╔╝██║██║   ██║██╔══██╗██║██╔══██║██║╚════╝██╔══██╗██║╚██╔╝██║╚════██║
██║ ╚═╝ ██║███████╗██║ ╚═╝ ██║╚██████╔╝██║  ██║██║██║  ██║███████╗ ██║  ██║██║ ╚═╝ ██║███████║
╚═╝     ╚═╝╚══════╝╚═╝     ╚═╝ ╚═════╝ ╚═╝  ╚═╝╚═╝╚═╝  ╚═╝╚══════╝ ╚═╝  ╚═╝╚═╝     ╚═╝╚══════╝
`);

__array__();
__console__();

app.all("/*", (req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "X-Requested-With, Content-Type");
  next();
});

const PORT = parseInt(process.env.SERVER_PORT);

app.use(express.json());
app.use(cors());
app.use(busboy());
app.use(express.urlencoded({ extended: false }));

app.get("/", (req, res) => {
  res.send("success");
});

app.use("/default", defaultRouter);
app.use("/tuf", require("./src/routers/tuf"));
// Signed TUF publishing (#68). Mounted before /admin: its own admin check also covers reads.
app.use("/admin/tuf", require("./src/routers/adminTuf").fromEnv());
app.use("/admin", adminRouter);
require("./src/modules/releaseSchema").ensureReleaseSchema(require("./src/modules/mysql"))
  .then(() => app.listen(PORT, () => console.info(`server opened at: http://0.0.0.0:${PORT}`)))
  .catch(() => { console.error("Release schema initialization failed"); process.exit(1); });
