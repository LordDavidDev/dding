
if prefix.startswith('/usr')
    configure_file(input: 'dding.in',
                   output: 'dding',
                   configuration: {'PREFIX': prefix},
                   install: true,
                   install_dir: '/etc/apparmor.d')
endif