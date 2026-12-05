use crate::store::{err, Result};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub fn resolve(config: &Path, default: PathBuf) -> Result<PathBuf> {
    let bytes = match fs::read(config) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(default),
        Err(error) => return Err(err(error)),
    };
    let path: PathBuf = serde_json::from_slice(&bytes).map_err(err)?;
    if !path.is_absolute() || !path.is_dir() {
        return Err(format!(
            "已选文献库不可用，请重新连接磁盘并打开 Scholar：{}",
            path.display()
        ));
    }
    Ok(path)
}

pub fn save(config: &Path, directory: &Path) -> Result<()> {
    let parent = config.parent().ok_or("无法定位文献库配置目录")?;
    fs::create_dir_all(parent).map_err(err)?;
    let mut stage = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
    serde_json::to_writer(&mut stage, directory).map_err(err)?;
    stage.flush().map_err(err)?;
    stage.as_file().sync_all().map_err(err)?;
    stage.persist(config).map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_default_then_switch_to_an_existing_directory() {
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path().join("library-location.json");
        let default = temp.path().join("Library");
        assert_eq!(resolve(&config, default.clone()).unwrap(), default);
        let chosen = temp.path().join("本地论文");
        fs::create_dir(&chosen).unwrap();
        save(&config, &chosen).unwrap();
        assert_eq!(resolve(&config, default.clone()).unwrap(), chosen);
        save(&config, Path::new("relative")).unwrap();
        assert!(resolve(&config, default).is_err());
    }
}
